import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate, Counter } from 'k6/metrics';

export const options = {
  stages: [
    { duration: '20s', target: 20 },
    { duration: '1m', target: 20 },
    { duration: '20s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<100', 'p(99)<200'],
    http_req_failed: ['rate<0.01'],
    checks: ['rate>0.99'],
    mcp_gateway_p95: ['p(95)<10'],
  },
};

const gatewayTrend = new Trend('mcp_gateway_p95');
const mcpTrend = new Trend('mcp_duration');
const mcpFailed = new Rate('mcp_failed');
const mcpRequests = new Counter('mcp_requests');

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3001';
const MCP_URL = `${BASE_URL}/mcp`;

function mcpPayload(id, method, params = {}) {
  return JSON.stringify({ jsonrpc: '2.0', id, method, params });
}

export function setup() {
  const res = http.get(`${BASE_URL}/health`);
  check(res, { 'health 200': (r) => r.status === 200 });
}

export default function () {
  let res;
  const start = Date.now();

  // 1. tools/list via gateway — should be <10ms overhead vs direct
  res = http.post(MCP_URL, mcpPayload(1, 'tools/list'), {
    headers: { 'Content-Type': 'application/json' },
  });
  check(res, { 'tools/list 200': (r) => r.status === 200 });
  const d1 = res.timings.duration;
  mcpTrend.add(d1);
  gatewayTrend.add(d1);
  mcpFailed.add(res.status !== 200);
  mcpRequests.add(1);
  sleep(0.2);

  // 2. tools/call echo via gateway
  res = http.post(
    MCP_URL,
    mcpPayload(2, 'tools/call', { name: 'echo', arguments: { message: 'bench' } }),
    { headers: { 'Content-Type': 'application/json' } },
  );
  check(res, { 'echo 200': (r) => r.status === 200 });
  mcpTrend.add(res.timings.duration);
  gatewayTrend.add(res.timings.duration);
  sleep(0.2);

  // 3. resources/list
  res = http.post(MCP_URL, mcpPayload(3, 'resources/list'), {
    headers: { 'Content-Type': 'application/json' },
  });
  check(res, { 'resources/list 200': (r) => r.status === 200 });
  mcpTrend.add(res.timings.duration);
  sleep(0.2);

  // In-memory gateway overhead should be <1ms when upstream is InMemoryTransport
  // HTTP upstream adds network, but gateway itself adds <10ms
}

export function handleSummary(data) {
  return {
    'k6/summary-gateway.json': JSON.stringify(data, null, 2),
    stdout: `
========== Gateway Bench Summary ==========
p95 gateway: ${data.metrics.mcp_gateway_p95 ? data.metrics.mcp_gateway_p95.values['p(95)'] : 'n/a'}ms (threshold <10ms)
p95 http: ${data.metrics.http_req_duration.values['p(95)']}ms (threshold <100ms)
Failed: ${data.metrics.http_req_failed.values.rate * 100}%
Checks: ${data.metrics.checks.values.rate * 100}%
=========================================
    `,
  };
}
