'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';

const {
	labeled, control, actionButton, actionRow, row, dot, switchButton, switchMotion, section, confirmDialog, connectionWarning
} = dxComponents;
const { proxyTypes, proxyTypeName } = dxRouting;

function parseProxyUrl(value) {
	const parts = /^(https?|socks5):\/\/(?:[^/?#\\]*@)?(\[[0-9a-f:.]+\]|[a-z0-9.-]+):(\d{1,5})\/?$/i.exec(value.trim());
	if (!parts)
		return null;
	const [, kind, host, port] = parts;
	try {
		const url = new URL(value.trim());
		const username = decodeURIComponent(url.username);
		const password = decodeURIComponent(url.password);
		if (+port < 1 || +port > 65535 || !!username !== !!password)
			return null;
		return { kind: kind.toLowerCase(), host, port, username, password };
	} catch {
		return null;
	}
}

function proxyEditor(proxy, busy, ui) {
	const save = ui.action('proxy_save:' + (proxy?.id ?? ''), 'Сохранить', null, busy, 'Сохраняем…', 'dx-apply');
	save.type = 'submit';
	const fields = [
		['name', 'Название', 'text', proxy?.name, { required: '', maxlength: 80 }],
		['host', 'Адрес', 'text', proxy?.host, { required: '', maxlength: 253, spellcheck: 'false' }],
		['port', 'Порт', 'number', proxy?.port, { required: '', min: 1, max: 65535, step: 1 }],
		['sni', 'Имя в сертификате (SNI)', 'text',
			proxy?.sni === proxy?.host?.toLowerCase() ? '' : proxy?.sni,
			{ maxlength: 253, spellcheck: 'false', placeholder: 'По умолчанию: адрес прокси' }],
		['username', 'Логин', 'text', '', { maxlength: 1024, autocomplete: 'off', spellcheck: 'false' }],
		['password', 'Пароль', 'password', '', { maxlength: 1024, autocomplete: 'new-password' }]
	];
	const inputs = {};
	const rows = fields.map(([key, label, type, value, options]) => {
		const id = 'dx-proxy-' + key;
		const input = inputs[key] = E('input', { class: 'dx-input', id, type, ...options });
		input.value = value ?? '';
		input.disabled = busy;
		return E('div', { class: 'dx-row dx-proxy-field' }, labeled(label, input));
	});
	const authOptions = [
		...(proxy?.authenticated ? [['keep', 'Оставить сохраненную']] : []),
		['set', proxy?.authenticated ? 'Заменить логин и пароль' : 'Указать логин и пароль'],
		['none', 'Без авторизации']
	];
	let auth = proxy?.authenticated ? 'keep' : 'none';
	let kind = proxy?.kind ?? 'http';
	const syncAuth = () => {
		for (const input of [inputs.username, inputs.password]) {
			input.closest('.dx-row').hidden = auth !== 'set';
			input.disabled = busy || auth !== 'set';
			input.required = auth === 'set';
			if (auth !== 'set')
				input.value = '';
		}
	};
	const syncKind = () => {
		inputs.sni.closest('.dx-row').hidden = kind !== 'https';
		inputs.sni.disabled = busy || kind !== 'https';
	};
	const typeControl = control('Тип', proxyTypes, kind, next => { kind = next; syncKind(); }, busy, 'dx-proxy-type');
	const authControl = control('Авторизация', authOptions, auth, next => { auth = next; syncAuth(); }, busy, 'dx-proxy-auth');
	const urlInput = E('input', {
		class: 'dx-input', id: 'dx-proxy-url', type: 'password', autocomplete: 'new-password',
		placeholder: 'socks5://логин:пароль@адрес:порт', maxlength: 4096,
		...(busy ? { disabled: '' } : {})
	});
	const importError = E('div', { class: 'dx-row dx-help', role: 'status', hidden: '' },
		'Укажи http://, https:// или socks5://, адрес и порт. Для авторизации нужны логин и пароль');
	const fillFromUrl = () => {
		const parts = parseProxyUrl(urlInput.value);
		importError.hidden = !!parts;
		if (!parts)
			return;
		typeControl[1].value = kind = parts.kind;
		authControl[1].value = auth = parts.username ? 'set' : 'none';
		inputs.host.value = parts.host;
		inputs.port.value = parts.port;
		inputs.sni.value = '';
		inputs.username.value = parts.username;
		inputs.password.value = parts.password;
		urlInput.value = '';
		syncAuth();
		syncKind();
		inputs.name.focus();
	};
	urlInput.addEventListener('keydown', event => {
		if (event.key === 'Enter') {
			event.preventDefault();
			fillFromUrl();
		}
	});
	const form = E('form', { class: 'dx-proxy-form', autocomplete: 'off' }, [
		E('div', { class: 'dx-row dx-proxy-field dx-proxy-row' }, [
			E('label', { class: 'dx-label', for: 'dx-proxy-url' }, 'Ссылка на прокси'),
			E('div', { class: 'dx-inline-actions dx-proxy-import' }, [
				urlInput, actionButton('Разобрать', fillFromUrl, busy)
			])
		]),
		importError,
		rows[0],
		E('div', { class: 'dx-row dx-proxy-field' }, typeControl),
		...rows.slice(1, 4),
		E('div', { class: 'dx-row dx-proxy-field' }, authControl),
		...rows.slice(4),
		E('div', { class: 'dx-row dx-inline-actions' }, [
			save,
			actionButton('Отмена', () => { ui.proxyEdit = null; ui.draw(); }, busy)
		])
	]);
	syncAuth();
	syncKind();
	form.addEventListener('submit', event => {
		event.preventDefault();
		ui.saveProxy({
			id: proxy?.id ?? '', revision: proxy?.revision ?? '', auth, kind,
			name: inputs.name.value.trim(), host: inputs.host.value.trim(), port: inputs.port.valueAsNumber,
			...(kind === 'https' ? { sni: inputs.sni.value.trim() } : {}),
			...(auth === 'set' ? { username: inputs.username.value, password: inputs.password.value } : {})
		});
	});
	return form;
}

function personalProxies(data, busy, ui) {
	const disabled = busy || !L.hasViewPermission();
	const proxies = data.proxies ?? [];
	const rows = proxies.flatMap(proxy => {
		const endpoint = proxy.host.includes(':') && !proxy.host.startsWith('[') ? '[' + proxy.host + ']' : proxy.host;
		const result = ui.proxyResults.get(proxy.id);
		const checked = result?.revision === proxy.revision;
		const references = proxy.references ?? [];
		const details = checked ? [
			proxy.kind === 'socks5' ? 'SOCKS5 ' + (result.socks_reply ?? (result.exit === 97 ? '· ошибка рукопожатия' : '—')) :
				'CONNECT ' + (result.connect || '—'),
			'HTTP ' + (result.code || '—'), ...(result.ip ? ['IP ' + result.ip] : []),
			...(result.loc ? ['loc ' + result.loc] : []), ...(result.colo ? ['colo ' + result.colo] : []),
			result.ms + ' мс',
			...(result.proxy_verify_error ? ['Сертификат прокси: ошибка проверки'] : []),
			...(result.exit ? ['curl ' + result.exit] : [])
		].join(' · ') : '';
		return [
			E('div', { class: 'dx-row dx-proxy-row' }, [
				E('div', { class: 'dx-proxy-address' }, [
					E('div', { class: 'dx-label' }, [proxy.name]),
					E('div', { class: 'dx-help' }, [proxyTypeName[proxy.kind] + ' · ' + endpoint + ':' + proxy.port]),
					...(proxy.sni && proxy.sni !== proxy.host ? [E('div', { class: 'dx-help' }, 'SNI · ' + proxy.sni)] : [])
				]),
				E('div', { class: 'dx-inline-actions' }, [
					ui.action('proxy_test:' + proxy.id, 'Проверить', () => ui.testProxy(proxy), disabled || !!ui.proxyEdit, 'Проверяем…'),
					actionButton('Изменить', () => { ui.proxyEdit = proxy; ui.draw(); }, disabled || !!ui.proxyEdit),
					ui.action('proxy_delete:' + proxy.id, 'Удалить', () => ui.deleteProxy(proxy),
						disabled || !!ui.proxyEdit || !!references.length, 'Удаляем…', 'dx-retry dx-danger')
				])
			]),
			...(references.length ? [E('ul', { class: 'dx-proxy-references dx-help' },
				references.map(ref => E('li', {}, [ref.label + (ref.active ? '' : ' (неактивно)')])))] : []),
			...(checked ? [row(result.ok ? 'Прокси работает' : 'Проверка не прошла', details, dot(result.ok ? 'good' : 'bad'))] : []),
			...(ui.proxyEdit?.id === proxy.id ? [proxyEditor(ui.proxyEdit, disabled, ui)] : []),
			...ui.errors('proxy_test:' + proxy.id, 'proxy_delete:' + proxy.id, 'proxy_save:' + proxy.id)
		];
	});
	if (ui.proxyEdit?.id === '')
		rows.push(proxyEditor(null, disabled, ui));
	rows.push(...ui.errors('proxy_save:'));
	const add = actionButton('Добавить', () => {
		ui.proxyEdit = { id: '' };
		ui.draw();
	}, disabled || !!ui.proxyEdit);
	return section('Личные прокси', [
		actionRow('Добавь свой прокси, чтобы выбрать его на вкладке «Сайты»', add),
		...rows
	]);
}

function connectionSettings(data, busy, ui) {
	const id = 'dx-xray-destination';
	const label = 'Использовать домен вместо IP-адреса';
	const enabled = data.xray.override_destination;
	const button = switchButton(label, { id, 'aria-checked': String(enabled), 'aria-describedby': id + '-help' }, true);
	button.disabled = busy || !L.hasViewPermission();
	button.addEventListener('click', async () => {
		const animate = switchMotion(button);
		await ui.setXrayDestination(!enabled);
		const updated = document.getElementById(id);
		if (updated && updated !== button) {
			updated.focus({ preventScroll: true });
			animate?.(updated);
		}
	});
	return section('Настройки подключения', [
		E('div', { class: 'dx-row', 'aria-busy': String(ui.pending('xray_settings')) }, [
			E('label', { class: 'dx-label', for: id }, label), button
		]),
		E('p', { class: 'dx-note', id: id + '-help' },
			'Если роутер распознает домен, он передает его серверу вместо IP-адреса. Это помогает приложениям вроде Claude на ПК работать через серверы без IPv6. Настройка действует на все маршруты Xray.'),
		...ui.errors('xray_settings')
	]);
}

function bindProxies(ui) {
	ui.proxyResults = new Map();

	const saveXrayDestination = (enabled, expected) =>
		ui.run('xray_settings', { enabled, expected }, 'Настройка Xray сохранена');
	ui.saveProxy = async payload => {
		const offerOverride = ui.data.xray?.override_destination === false;
		if (payload.id && ui.data.enabled && !offerOverride && !await confirmDialog({
			title: 'Сохранить изменения прокси?',
			text: 'При изменении настроек PassWall2 перезапустится. ' + connectionWarning,
			confirm: 'Сохранить'
		}))
			return;
		const editor = ui.proxyEdit;
		const save = extra => ui.run('proxy_save', { ...payload, ...extra }, 'Прокси сохранен',
			{ key: 'proxy_save:' + payload.id });
		const askOverride = restart => confirmDialog({
			title: 'Использовать домен вместо IP-адреса?',
			text: 'Без этой настройки приложения, которые подключаются по IP, могут не работать через прокси' +
				(restart ? '. При применении PassWall2 перезапустится' : ''),
			confirm: 'Включить', cancel: 'Не сейчас'
		});
		let reply = await save({ offer_override: offerOverride });
		const staged = reply?.state === 'proxy_override_choice';
		if (staged) {
			const enabled = await askOverride(true);
			reply = await save({ override_destination: enabled });
		}
		if (reply?.state === 'done' || reply?.state === 'restart_failed') {
			ui.proxyEdit = null;
			ui.proxyResults.delete(payload.id);
			ui.draw();
			if (!staged && reply.state === 'done' && ui.data.xray?.override_destination === false &&
				await askOverride(ui.data.enabled))
				await saveXrayDestination(true, false);
		} else if (reply && editor?.id && ui.proxyEdit === editor) {
			ui.proxyEdit = ui.data.proxies?.find(proxy => proxy.id === editor.id) ?? null;
			ui.draw();
		}
	};
	ui.testProxy = async proxy => {
		const { id, revision } = proxy;
		ui.proxyResults.delete(id);
		const reply = await ui.run('proxy_test', { id, revision }, '', { refresh: false, key: 'proxy_test:' + id });
		if (reply?.proxy) {
			ui.proxyResults.set(id, reply.proxy);
			ui.draw();
		}
	};
	ui.deleteProxy = async proxy => {
		if (!await confirmDialog({
			title: 'Удалить прокси?',
			text: proxy.name,
			confirm: 'Удалить',
			danger: true
		}))
			return;
		const reply = await ui.run('proxy_delete', { id: proxy.id, revision: proxy.revision }, 'Прокси удален',
			{ key: 'proxy_delete:' + proxy.id });
		if (reply?.state === 'done')
			ui.proxyResults.delete(proxy.id);
	};
	ui.setXrayDestination = async enabled => {
		const expected = ui.data.xray.override_destination;
		if (ui.data.enabled && !await confirmDialog({
			title: 'Изменить глобальную настройку Xray?',
			text: 'PassWall2 перезапустится. ' + connectionWarning,
			confirm: 'Применить'
		}))
			return;
		await saveXrayDestination(enabled, expected);
	};
}

return baseclass.extend({ personalProxies, connectionSettings, bindProxies });
