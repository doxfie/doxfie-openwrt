// Run with Node. Simulate LuCI refreshing the overview after the worker finishes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync(__dirname + '/../luci-app-doxfie/htdocs/luci-static/resources/doxfie/service.js', 'utf8');
const code = source.slice(source.indexOf('function updateNotice'), source.indexOf('function componentsUpdate'));
const before = { doxfie: '1.1.32-r1', xray: '1', passwall: '2' };

async function check(changes, expected, state = 'pending', panel = true, result = 'done') {
	const storage = new Map();
	const start = new Function('localStorage', code + 'return continueComponents;')({
		getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
	});
	const messages = [];
	const management = {
		versions: state === 'done' ? { ...before, ...changes } : before,
		components: { state }, panel_update: panel ? { versions: before, at: 123 } : null
	};
	const ui = {
		data: { management }, notify: text => messages.push(text),
		async run(action, payload, success, options) {
			assert.equal(action, 'components_update');
			assert.equal(!!options.start, state === 'running');
			assert.equal(success, '');
			management.versions = { ...before, ...changes };
			management.components = { state: result };
			return { state: result };
		}
	};
	await start(ui);
	await start(ui);
	assert.deepEqual(messages, expected ? [expected] : []);
}

(async () => {
	await check({}, 'DoxfieVPN обновлен');
	await check({ xray: '3' }, 'Xray обновлен');
	await check({ passwall: '4' }, 'PassWall2 обновлен', 'running');
	await check({ xray: '3', passwall: '4' }, 'Xray и PassWall2 обновлены', 'done');
	await check({}, null, 'pending', false);
	await check({ xray: '3' }, 'Xray обновлен', 'pending', false);
	await check({}, null, 'pending', true, 'failed');
	await check({ passwall: null }, 'DoxfieVPN обновлен');
	console.log('ok update notifications');
})();
