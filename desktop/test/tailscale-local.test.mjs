// ATO-3439 (desktop part of core #2161): a server reached over Tailscale is on
// the operator's own network, not a cloud provider. Tailscale gives devices
// addresses in the RFC 6598 range 100.64.0.0/10 and MagicDNS names under
// .ts.net; its IPv6 range fd7a:115c:a1e0::/48 was already unique-local.
// The desktop keeps four copies of the rule; all four must agree.
// Run: npm run build && npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isLocalServerUrl } = require('../out/main/local-server-url.js');
const { isOtherComputerOnNetworkUrl } = require('../out/main/agent-cli.js');
const { projectLocalUrl } = require('../renderer/project-model.js');
const lanSource = readFileSync(new URL('../renderer/lan-provider.js', import.meta.url), 'utf8');
const lan = {URL};
runInNewContext(lanSource, lan);

const TAILSCALE = ['http://100.101.102.103:8080', 'http://100.64.0.1', 'http://100.127.255.254:1234',
  'http://linux-box.tail1234.ts.net:8080', 'http://LINUX-BOX.TAIL1234.TS.NET.:8080/v1', 'http://[fd7a:115c:a1e0::1]:8080'];
const PUBLIC = ['http://100.63.255.255', 'http://100.128.0.1', 'https://ts.net', 'https://notts.net/v1', 'https://ts.net.example.com'];

test('a Tailscale address or MagicDNS name is a local server, not a cloud one', () => {
  for (const url of TAILSCALE) {
    assert.equal(isLocalServerUrl(url), true, url);
    assert.equal(projectLocalUrl(url), true, url);
  }
});

test('a Tailscale peer counts as another computer on the network (no key needed)', () => {
  for (const url of TAILSCALE) {
    assert.equal(isOtherComputerOnNetworkUrl(url), true, url);
    assert.equal(lan.lanIsOtherComputerUrl(url), true, url);
  }
  assert.equal(lan.lanAddressToBaseUrl('linux-box.tail1234.ts.net:8080').baseUrl, 'http://linux-box.tail1234.ts.net:8080');
  assert.equal(lan.lanAddressToBaseUrl('100.101.102.103:8080').baseUrl, 'http://100.101.102.103:8080');
});

test('the public neighbours of the range and look-alike names stay public', () => {
  for (const url of PUBLIC) {
    assert.equal(isLocalServerUrl(url), false, url);
    assert.equal(projectLocalUrl(url), false, url);
    assert.equal(isOtherComputerOnNetworkUrl(url), false, url);
    assert.equal(lan.lanIsOtherComputerUrl(url), false, url);
  }
});
