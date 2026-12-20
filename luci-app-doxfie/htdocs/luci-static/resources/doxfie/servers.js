'use strict';
'require baseclass';
'require dom';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.proxies as dxProxies';
'require doxfie.api as dxApi';

const { row, actionRow, actionButton, section, statusTransition } = dxComponents;
const { bridgeName, assets } = dxRouting;
const { personalProxies, connectionSettings } = dxProxies;
const { pollOperation, pingNode, operationMessages } = dxApi;

function servers(ui, pingButton, results, checking) {
	const { data, busy } = ui;
	const nodes = data.nodes;
	const nodeRows = nodes.map(node => {
		const name = bridgeName(node);
		const label = E('span', { class: 'dx-server-name' }, name.replace(/ · мост$/, ''));
		if (name.endsWith(' · мост'))
			label.append(E('span', { class: 'dx-bridge' }, 'Мост'));
		if (data.mode === 'manual' && node.id === data.selected)
			label.append(' · выбран');
		const latency = E('span', { class: 'dx-server-latency', 'data-server-id': node.id });
		updateLatency(latency, results.get(node.id), checking);
		return row(label, latency, bridgeFlag(node));
	});
	if (nodes.length)
		nodeRows.unshift(actionRow('Проверяет доступность серверов и показывает время ответа', pingButton));
	else
		nodeRows.push(row('В подписке пока нет серверов', ''));
	nodeRows.push(E('div', { class: 'dx-server-ping-error' }, ui.errors('server_ping')));
	return [
		section('Серверы из подписки', nodeRows),
		...(data.xray ? [connectionSettings(data, busy, ui)] : []),
		personalProxies(data, busy, ui)
	];
}

const countries = {
	'Финляндия': 'FI', 'Германия': 'DE', 'Польша': 'PL',
	'Нидерланды': 'NL', 'Австрия': 'AT', 'США': 'US'
};

function bridgeFlag(node) {
	const country = Object.keys(countries).find(name => bridgeName(node).includes(name));
	return country ? E('img', { class: 'dx-flag', src: `${assets}/flags/${countries[country]}.svg`, alt: '' }) : null;
}

function latencyLabel(result, checking) {
	if (checking && !result)
		return '…';
	if (result?.state === 'ok' && Number.isFinite(result.ms))
		return Math.round(result.ms).toLocaleString('ru-RU') + ' мс';
	if (result?.state === 'timeout')
		return 'Нет ответа';
	if (result?.state === 'http_error')
		return `HTTP ${result.code}`;
	return result ? 'Нет замера' : '';
}

function updateLatency(value, result, checking) {
	const label = latencyLabel(result, checking);
	const previous = value.dataset.label;
	const ms = result?.state === 'ok' ? result.ms : null;
	// The probe measures a complete HTTPS request, including connection setup.
	const tone = !result ? '' : !Number.isFinite(ms) || ms > 800 ? 'slow' : ms > 400 ? 'medium' : 'fast';
	if (value.dataset.tone !== tone)
		value.dataset.tone = tone;
	if (previous !== label) {
		value.dataset.label = label;
		dom.content(value, [statusTransition(previous, label)]);
	}
}

function createServersPage(ui) {
	let checking = false;
	const results = new Map();

	const pingButton = actionButton('Проверить', checkServers, false, 'dx-ping');
	pingButton.dataset.dxAction = 'server_ping';

	const syncPingRows = () => {
		for (const value of ui.panel.querySelectorAll('.dx-server-latency')) {
			updateLatency(value, results.get(value.dataset.serverId), checking);
		}
	};
	const setPingError = message => {
		ui.setError('server_ping', message);
		const container = ui.panel.querySelector('.dx-server-ping-error');
		if (container)
			dom.content(container, ui.errors('server_ping'));
	};
	async function checkServers() {
		if (checking)
			return;
		checking = true;
		setPingError();
		results.clear();
		const total = ui.data.nodes.length;
		pingButton.setAttribute('aria-disabled', 'true');
		pingButton.textContent = 'Проверяем…';
		syncPingRows();
		const useResults = reply => {
			for (const [id, result] of Object.entries(reply.results ?? {}))
				results.set(id, result);
			const progress = results.size ? `Проверяем ${results.size}/${total}…` : 'Проверяем…';
			if (pingButton.textContent !== progress)
				pingButton.textContent = progress;
			syncPingRows();
		};

		try {
			const reply = await pollOperation(await pingNode(''), total * 14 + 15, {
				action: 'server_ping', progress: useResults
			});
			if (reply.state !== 'done')
				setPingError(operationMessages[reply.state] ?? 'Не удалось завершить проверку серверов');
		} catch {
			setPingError('Не удалось получить результаты проверки');
		} finally {
			checking = false;
			pingButton.removeAttribute('aria-disabled');
			pingButton.textContent = 'Проверить';
			syncPingRows();
		}
	}

	return () => servers(ui, pingButton, results, checking);
}

return baseclass.extend({ createServersPage });
