'use strict';
'require baseclass';
'require dom';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.proxies as dxProxies';
'require doxfie.api as dxApi';

const { row, linkRow, section, control, actionButton } = dxComponents;
const {
	modeLabel, bridgeName, passwall, assets, serverOptions, validServer, fallbackTarget,
	defaultServerLabel
} = dxRouting;
const { personalProxies } = dxProxies;
const { pollOperation, pingNode, operationMessages } = dxApi;

function servers(ui, shared, onSharedChange, pingButton, results, checking) {
	const data = ui.data;
	const busy = ui.applying || ui.busy;
	const nodes = data.nodes;
	const fallback = nodes.find(node => node.id === data.fallback);
	const routes = [row('Маршрутизация', modeLabel(data))];
	if (data.mode === 'rules') {
		routes.push(E('p', { class: 'dx-note' },
			'Правила PassWall2 определяют, какие сайты открываются напрямую и через какой сервер идут остальные'));
	}
	if (data.mode === 'auto')
		routes.push(row('Запасной сервер', fallback ? bridgeName(fallback) : '—'));
	routes.push(linkRow(data.mode === 'rules' ? 'Настроить правила в PassWall2' : 'Настроить сервер в PassWall2',
		`${passwall}/settings`));

	const nodeRows = nodes.map(node => {
		const selected = data.mode === 'manual' && node.id === data.selected;
		const name = bridgeName(node) + (selected ? ' · выбран' : '');
		const latency = E('span', { class: 'dx-server-latency', 'data-server-id': node.id },
			latencyLabel(results.get(node.id), checking));
		return row(name, latency, bridgeFlag(node));
	});
	if (!nodeRows.length)
		nodeRows.push(row('В PassWall2 пока нет серверов', ''));
	nodeRows.push(E('div', { class: 'dx-server-ping-error' }, ui.errors('server_ping')));

	return [
		shared && L.hasViewPermission() ? sharedServer(shared, nodes, busy, onSharedChange) : section('Сервер', routes),
		personalProxies(data, busy, ui),
		section('Серверы из подписки', nodeRows, nodes.length ? pingButton : null)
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
	return result ? 'Нет замера' : '—';
}

function sharedServer(shared, nodes, busy, onChange) {
	const auto = shared.mode === 'auto';
	const fallbacks = nodes.filter(node => shared.auto_fallbacks.includes(node.id));
	const inputs = auto ? fallbacks : nodes;
	const selector = control(auto ? 'Запасной сервер' : 'Страна', serverOptions(inputs),
		validServer(shared, nodes) ? shared.target : '', target => onChange(shared.mode, target),
		busy || !inputs.length, 'dx-shared-target', 'Выбрать страну');
	const rows = [
		row('Режим', auto ? 'Авто' : 'Вручную'),
		E('div', { class: 'dx-row' }, selector),
		E('p', { class: 'dx-note' }, fallbacks.length ?
			'Его используют правила, где выбран «Сервер по умолчанию»' :
			'Для Авто нужны два подходящих сервера в одной группе подписки')
	];
	if (auto || fallbacks.length) {
		const switchMode = actionButton(auto ? 'Выбрать вручную' : 'Включить Авто', () => {
			if (auto)
				onChange('manual', '');
			else
				onChange('auto', fallbackTarget(fallbacks.map(node => node.id), shared.target));
		}, busy);
		rows.push(E('div', { class: 'dx-row' }, [switchMode]));
	}
	return section(defaultServerLabel, rows);
}

function createServersPage(ui) {
	let checking = false;
	const results = new Map();

	const pingButton = E('button', { type: 'button', class: 'dx-ping', 'data-dx-action': 'server_ping' }, 'Проверить');

	const syncPingRows = () => {
		for (const value of ui.panel.querySelectorAll('.dx-server-latency')) {
			const label = latencyLabel(results.get(value.dataset.serverId), checking);
			if (value.textContent !== label)
				value.textContent = label;
		}
	};
	const setPingError = message => {
		ui.setError('server_ping', message);
		const container = ui.panel.querySelector('.dx-server-ping-error');
		if (container)
			dom.content(container, ui.errors('server_ping'));
	};
	pingButton.addEventListener('click', async () => {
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
	});

	return (shared, onChange) => servers(ui, shared, onChange, pingButton, results, checking);
}

return baseclass.extend({ createServersPage });
