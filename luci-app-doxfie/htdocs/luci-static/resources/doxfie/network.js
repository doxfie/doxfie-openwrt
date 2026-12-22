'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.presets as dxPresets';

const { section, row, emptyList, linkRow, confirmRestart, control } = dxComponents;
const { passwall, sharedRoute, bridgeName } = dxRouting;
const { proxyOverrideWarning } = dxPresets;

function dnsTab(data, ui) {
	const dns = data.management.dns;
	return [
		section('Резолверы', [
			row('DoH', dns.doh.length ? dns.doh.map(value => {
				try { return new URL(value).hostname; } catch { return value; }
			}).join(', ') : 'Не настроен'),
			row('DNS для прямого трафика', dns.direct || 'По умолчанию'),
			row('DNS для VPN', dns.remote || 'По умолчанию'),
			row('FakeDNS для правил', dns.fake ? 'Включен' : 'Выключен'),
			linkRow('Настройки DNS в PassWall2', passwall + '/settings')
		]),
		section('Проверка DNS с роутера', [
			row('Локальный DNS', ui.dns ? ui.dns.lan ? 'Отвечает' : 'Нет ответа' : '—'),
			row('Резолвер прямого трафика', ui.dns ? ui.dns.direct ? 'Отвечает' : 'Нет ответа' : '—'),
			...ui.errors('dns_check')
		], ui.action('dns_check', 'Проверить DNS', () => ui.run('dns_check', {}, ''), ui.busy || !L.hasViewPermission(), 'Проверяем…'))
	];
}

function deviceRouteName(data, target) {
	if (target === sharedRoute)
		return 'Автовыбор';
	const node = data.nodes.find(item => item.id === target);
	if (node)
		return bridgeName(node);
	const proxy = data.proxies?.find(item => item.id === target);
	return proxy ? 'Прокси · ' + proxy.name : 'Сервер недоступен';
}

function devicesTab(data, ui) {
	const shared = data.shunt?.shared;
	const choices = [
		['@normal', 'По правилам сайтов'], ['@direct', 'Все напрямую']
	];
	const rows = data.management.devices.flatMap(device => {
		const key = 'device:' + device.mac;
		const onChange = async target => {
			if (target === device.target || (data.enabled && !await confirmRestart('Изменить маршрут устройства?', 'Изменить')))
				return ui.draw();
			ui.run('device', {
				mac: device.mac, expected: device.target, target,
				profile: data.shunt.id, revision: shared.revision
			}, 'Маршрут устройства сохранен', { key });
		};
		// Legacy ACLs remain visible until the user switches to a supported route.
		const legacy = !choices.some(([value]) => value === device.target);
		const [label, select] = control(device.name, choices, legacy ? '' : device.target, onChange,
			ui.busy || !shared || !L.hasViewPermission(), 'dx-dev-' + device.mac.replace(/:/g, ''),
			legacy ? deviceRouteName(data, device.target) : null);
		if (legacy)
			select.options[0].hidden = true;
		const info = [device.ip, device.mac].filter(value => value && value !== device.name);
		if (ui.pending(key))
			info.push('Сохраняем…');
		const details = select.id + '-details';
		label.append(E('span', { class: 'dx-help', id: details }, info.join(' · ')));
		select.setAttribute('aria-describedby', details);
		return [
			E('div', { class: 'dx-row dx-device-row', 'aria-busy': String(ui.pending(key)) }, [label, select]),
			...proxyOverrideWarning(data, device.target, ui),
			...ui.errors(key)
		];
	});
	if (!rows.length)
		rows.push(emptyList('Нет устройств с активной DHCP-арендой'));
	if (data.management.strict)
		rows.push(E('p', { class: 'dx-note' }, 'Защита выбранных сервисов действует и для устройств с прямым маршрутом'));
	return [section('Устройства', rows)];
}

return baseclass.extend({ dnsTab, devicesTab });
