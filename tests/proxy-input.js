// Run with node from the repository. Sample credentials only.
const assert = require('assert');
const source = require('fs').readFileSync(__dirname + '/../luci-app-doxfie/htdocs/luci-static/resources/doxfie/proxies.js', 'utf8');
const start = source.indexOf('const proxyHost'), end = source.indexOf('function drawEditor');
const parse = new Function(source.slice(start, end) + 'return parseProxy;')();
const check = (text, expected) => {
	const got = parse(text);
	const { kind, host, port, username, password, name } = got ?? {};
	assert.strictEqual(got && [kind, host, port, username, password, name].join('|'), expected, text);
};
const H = '203.0.113.5|9999|user|pa55|';
for (const [text, expected] of [
	['http://user:pa55@203.0.113.5:9999', 'http|' + H],
	['https://user:pa55@203.0.113.5:9999/', 'https|' + H],
	['  socks5://user:pa55@203.0.113.5:9999 ', 'socks5|' + H],
	['SOCKS5H://user:pa55@203.0.113.5:9999', 'socks5|' + H],
	['curl -x http://user:pa55@203.0.113.5:9999 https://i.pn', 'http|' + H],
	['curl https://i.pn:443 -x "socks5://user:pa55@203.0.113.5:9999"', 'socks5|' + H],
	['curl --proxy=\'http://user:pa55@203.0.113.5:9999\' i.pn', 'http|' + H],
	['http://user:pa55@203.0.113.5:9999:my claude[https://x.example/r?a=1&b=c@d]', 'http|' + H + 'my claude'],
	['socks5://user:pa55@203.0.113.5:9999:claude[]', 'socks5|' + H + 'claude'],
	['203.0.113.5:9999:user:pa55', '|' + H],
	['203.0.113.5:9999:user:pa55:https://x.example/refresh?id=1', '|' + H],
	['203.0.113.5:9999:user:pa55:[https://x.example/refresh]', '|' + H],
	['user:pa55@203.0.113.5:9999', '|' + H],
	['203.0.113.5:9999@user:pa55', '|' + H],
	['user:pa55:203.0.113.5:9999', '|' + H],
	['socks5://203.0.113.5:9999:user:pa55', 'socks5|' + H],
	['proxy.example.com:8080', '|proxy.example.com|8080|||'],
	['http://proxy.lan:3128', 'http|proxy.lan|3128|||'],
	['http://[2001:db8::1]:8080', 'http|[2001:db8::1]|8080|||'],
	['[2001:db8::1]:8080:user:pa55', '|[2001:db8::1]|8080|user|pa55|'],
	['http://user:p%40ss@203.0.113.5:9999', 'http|203.0.113.5|9999|user|p@ss|'],
	['http://user:50%off@203.0.113.5:9999', 'http|203.0.113.5|9999|user|50%off|'],
	['203.0.113.5:9999:user:p@s%40:x', '|203.0.113.5|9999|user|p@s%40:x|'],
	['203.0.113.5:9999:a-res-country-KZ-asn-1-session-6b0a:pa55', '|203.0.113.5|9999|a-res-country-KZ-asn-1-session-6b0a|pa55|'],
	['', null], ['203.0.113.5', null], ['203.0.113.5:99999', null], ['999.1.1.1:80', null], ['1.2.3:80', null], ['localhost:80', null], ['http://proxy:3128', null], ['-bad-.example.com:80', null], ['203.0.113.05:80', null],
	['user.name:12345:203.0.113.5:9999', '|203.0.113.5|9999|user.name|12345|'], ['203.0.113.5:9999:proxy.name:8080', '|203.0.113.5|9999|proxy.name|8080|'],
	['proxy.example.com:9999:user:pa55', '|proxy.example.com|9999|user|pa55|'], ['user:pa55:proxy.example.com:9999', '|proxy.example.com|9999|user|pa55|'],
	['socks4://user:pa55@203.0.113.5:9999', null], ['http://user@203.0.113.5:9999', null],
	['203.0.113.5:9999:user', null], ['https://i.pn', null], ['curl https://i.pn', null], ['привет мир', null],
	['http://203.0.113.5:9999:claude', null],
	['curl -x http://203.0.113.5:9999 -U user:pa55 https://i.pn', null]
]) {
	try { check(text, expected); } catch (e) { process.exitCode = 1; console.log('FAIL', text, '=>', e.actual); }
}
console.log(process.exitCode ? 'failed' : 'ok proxy input');
