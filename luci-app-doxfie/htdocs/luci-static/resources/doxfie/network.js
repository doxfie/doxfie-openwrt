'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.presets as dxPresets';

const { section, emptyList, confirmRestart, control, editInput, editableName, actionButton } = dxComponents;
const { sharedRoute, bridgeName } = dxRouting;
const { proxyOverrideWarning } = dxPresets;

function deviceRouteName(data, target) {
	if (target === sharedRoute)
		return 'Автовыбор';
	const node = data.nodes.find(item => item.id === target);
	if (node)
		return bridgeName(node);
	const proxy = data.proxies?.find(item => item.id === target);
	return proxy ? 'Прокси · ' + proxy.name : 'Сервер недоступен';
}

function bindDevices(ui) {
	const drafts = ui.deviceDrafts = new Map();
	ui.deviceSearch = '';
	ui.saveDevices = async () => {
		const changes = [...drafts.values()].map(({ mac, alias, target, expected, expectedAlias }) =>
			({ mac, alias: alias.trim(), target, expected, expectedAlias }));
		if (!changes.length || ui.deviceConflict || !L.hasViewPermission())
			return;
		const routes = changes.some(item => item.target !== item.expected);
		if (routes && ui.data.enabled && !await confirmRestart('Сохранить маршруты устройств?'))
			return;
		const { profile, revision } = drafts.values().next().value;
		await ui.run('devices_save', { changes, profile, revision }, 'Настройки устройств сохранены');
	};
}

function deviceRow(device, data, ui, stale) {
	const mac = device.mac;
	const id = 'dx-dev-' + mac.replace(/:/g, '');
	const drafts = ui.deviceDrafts;
	const shared = data.shunt?.shared;
	const disabled = ui.busy || !shared || !L.hasViewPermission() || stale;
	const current = () => drafts.get(mac) ?? {
		mac, alias: device.alias ?? '', expectedAlias: device.alias ?? '', expected: device.target,
		target: device.target, profile: data.shunt?.id, revision: shared?.revision, device
	};
	const edit = patch => {
		const item = { ...current(), ...patch };
		if (item.target === item.expected && item.alias.trim() === item.expectedAlias)
			drafts.delete(mac);
		else
			drafts.set(mac, item);
		ui.updateDeviceBar();
	};
	const choices = [['@normal', 'По общим правилам'], ['@direct', 'Все напрямую']];
	const target = current().target;
	const legacy = !choices.some(([value]) => value === target);
	const [, select] = control(device.name, choices, legacy ? '' : target, value => {
		edit({ target: value });
		ui.draw();
	}, disabled, id, legacy ? deviceRouteName(data, target) : null);
	if (legacy)
		select.options[0].hidden = true;
	const details = E('span', { class: 'dx-help', id: id + '-details' });
	const name = editableName({
		id: id + '-name', label: 'Имя устройства ' + mac, action: 'Переименовать устройство',
		fieldClass: 'dx-device-name', disabled, fallback: device.name,
		read: () => current().alias,
		change: alias => edit({ alias }),
		onDisplay: text => {
			select.setAttribute('aria-label', 'Маршрут устройства «' + text + '»');
			details.textContent = [device.ip, mac].filter(value => value && value !== text).join(' · ');
			details.hidden = !details.textContent;
		}
	});
	const info = E('div', { class: 'dx-label' }, [name, details]);
	select.setAttribute('aria-describedby', details.id);
	const rows = [E('div', { class: 'dx-row dx-device-row' }, [info, select])];
	if (stale) {
		rows.push(E('div', { class: 'dx-action-error' }, [
			E('span', { role: 'alert' }, 'Данные устройства изменились. Отмени правку и проверь настройки'),
			actionButton('Отменить правку', () => {
				drafts.delete(mac);
				ui.updateDeviceBar();
				ui.draw();
			}, ui.busy)
		]));
	}
	return [...rows, ...proxyOverrideWarning(data, target, ui)];
}

function devicesTab(data, ui) {
	const devices = new Map(data.management.devices.map(device => [device.mac, device]));
	const stale = new Set();
	for (const [mac, draft] of ui.deviceDrafts) {
		const item = devices.get(mac);
		if (!item || draft.expected !== item.target || draft.expectedAlias !== (item.alias ?? '') ||
			draft.profile !== data.shunt?.id || draft.revision !== data.shunt?.shared?.revision) {
			stale.add(mac);
			if (!item)
				devices.set(mac, { ...draft.device, ip: '' });
		}
	}
	ui.deviceConflict = stale.size > 0;
	const refresh = ui.action('devices_read', 'Обновить', ui.refreshDevices, ui.busy, 'Обновляем…');
	const search = editInput('dx-device-search', 'Поиск по имени, IP или MAC', ui.deviceSearch,
		{ type: 'search', placeholder: 'Имя, IP, MAC' });
	search.disabled = ui.busy || (!devices.size && !ui.deviceSearch);
	const tools = E('div', { class: 'dx-row dx-search-tools' }, [search, refresh]);
	const intro = E('div', { class: 'dx-row' },
		'Выбери, как устройства домашней сети будут подключаться к интернету');
	const explanation = E('p', { class: 'dx-note' },
		'По умолчанию для всех устройств действуют настройки вкладки «Правила». В режиме «Все напрямую» устройство работает без VPN' +
		(data.management.strict ? '. Сервисы с включенным Kill switch могут быть недоступны' : ''));
	const results = E('div', { class: 'dx-device-results' });
	const main = section('Устройства', [intro, explanation, tools, ...ui.errors('devices_read'), results]);
	const title = main.querySelector('h2');
	title.setAttribute('aria-live', 'polite');
	const saved = section('Сохраненные устройства', []);
	const savedCard = saved.querySelector('.dx-card');
	const drawRows = () => {
		const query = ui.deviceSearch.trim().toLowerCase();
		const macQuery = /^[\da-f:-]+$/.test(query) ? query.replace(/[:-]/g, '') : '';
		const live = [], offline = [];
		for (const device of devices.values()) {
			const draft = ui.deviceDrafts.get(device.mac);
			if (query && !(macQuery && device.mac.replace(/:/g, '').includes(macQuery)) &&
				![device.name, device.ip, device.mac, device.alias, draft?.alias]
				.some(value => value?.toLowerCase().includes(query)))
				continue;
			(device.ip ? live : offline).push(device);
		}
		const rows = group => group.flatMap(device => deviceRow(device, data, ui, stale.has(device.mac)));
		const found = live.length + offline.length;
		title.textContent = 'Устройства · ' + (query ? found + ' из ' : '') + devices.size;
		results.replaceChildren(...rows(live));
		if (!live.length && (!query || !found))
			results.append(emptyList(query ? 'Ничего не найдено' : 'Нет устройств с активной DHCP-арендой'));
		saved.hidden = !offline.length;
		savedCard.replaceChildren(E('div', { class: 'dx-row dx-help' },
			'У этих устройств нет активной DHCP-аренды. Имена и маршруты сохранены'), ...rows(offline));
	};
	search.addEventListener('input', () => {
		ui.deviceSearch = search.value;
		drawRows();
	});
	drawRows();
	return [main, saved];
}

return baseclass.extend({ devicesTab, bindDevices });
