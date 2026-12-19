'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';

const { section, row, linkRow, confirmRestart, control } = dxComponents;
const { passwall } = dxRouting;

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

function devicesTab(data, ui) {
	const rows = data.management.devices.flatMap(device => {
		const key = 'device:' + device.mac;
		const onChange = async mode => {
			if (mode !== device.mode && (!data.enabled || await confirmRestart('Изменить маршрут устройства?', 'Изменить'))) {
				ui.run('device', {
					mac: device.mac, expected: device.mode, mode,
					profile: data.shunt?.id, revision: data.shunt?.shared?.revision
				}, 'Маршрут устройства сохранен', { key });
			} else {
				ui.draw();
			}
		};
		const label = device.name + (device.ip ? ' · ' + device.ip : '') + ' · ' + device.mac;
		return [
			E('div', { class: 'dx-row', 'aria-busy': String(ui.pending(key)) }, control(
				label + (ui.pending(key) ? ' · Сохраняем…' : ''), [
					['normal', 'Как настроено'], ['direct', 'Все напрямую'], ['vpn', 'Все через VPN']
				], device.mode, onChange, ui.busy || !data.shunt?.shared || !L.hasViewPermission(), 'dx-dev-' + device.mac.replace(/:/g, ''))),
			...ui.errors(key)
		];
	});
	if (!rows.length)
		rows.push(row('Нет активных DHCP-аренд', ''));
	if (data.management.strict)
		rows.push(E('p', { class: 'dx-note' }, 'Защита выбранных сервисов действует и для устройств с прямым маршрутом'));
	return [section('Устройства', rows)];
}

return baseclass.extend({ dnsTab, devicesTab });
