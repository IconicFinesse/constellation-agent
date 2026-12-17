import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress, assertPublicUrl, webRead, extractReadable } from './web.mjs';

test('egress classifier: private/loopback/reserved refused, public allowed', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.3.4', '172.31.255.255', '192.168.1.224', '100.71.41.124', '100.127.0.1', '169.254.1.1', '0.0.0.0', '224.0.0.1', '198.51.100.7', '::1', 'fe80::1', 'fd00::1', '::ffff:192.168.1.1', 'ff02::1']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
});

const lookupFor = (map) => async (host) => {
  const addrs = map[host];
  if (!addrs) throw new Error('ENOTFOUND');
  return addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
};

test('assertPublicUrl: a host resolving to ANY non-public address is refused', async () => {
  const lookup = lookupFor({ 'sneaky.example': ['8.8.8.8', '192.168.1.1'], 'good.example': ['8.8.8.8'] });
  await assert.rejects(() => assertPublicUrl('https://sneaky.example/', lookup), /non-public/);
  const ok = await assertPublicUrl('https://good.example/path', lookup);
  assert.equal(ok.hostname, 'good.example');
  await assert.rejects(() => assertPublicUrl('file:///etc/passwd', lookup), /protocol/);
  await assert.rejects(() => assertPublicUrl('https://missing.example/', lookup), /cannot resolve/);
});

test('webRead: a redirect into a private address is refused at the hop', async () => {
  const lookup = lookupFor({ 'good.example': ['8.8.8.8'], 'internal.example': ['10.0.0.9'] });
  const fetchImpl = async () => new Response('', { status: 302, headers: { location: 'https://internal.example/secret' } });
  await assert.rejects(() => webRead('https://good.example/', { lookup, fetchImpl }), /non-public/);
});

test('webRead: readable text extraction', async () => {
  const lookup = lookupFor({ 'good.example': ['8.8.8.8'] });
  const fetchImpl = async () => new Response('<html><head><title> Hello   World </title><style>.x{}</style></head><body><script>evil()</script><p>Some &amp; text</p></body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
  const out = await webRead('https://good.example/', { lookup, fetchImpl });
  assert.equal(out.title, 'Hello World');
  assert.equal(out.text, 'Some & text');
  const plain = extractReadable('no tags here', 'https://x/');
  assert.equal(plain.text, 'no tags here');
});
