'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';

const {
	labeled, described, settingRow, control, buttonControl, actionButton, actionRow, listIntro, segments, row, dot, compactSwitch, heightMotion, redrawCard, section, confirmDialog, connectionWarning
} = dxComponents;
const { proxyTypes, proxyTypeName } = dxRouting;

const proxyHost = String.raw`\[[0-9a-f:.]+\]|[a-z0-9-]+(?:\.[a-z0-9-]+)+`;
const proxyPort = String.raw`\d{1,5}`;
const proxyEndpoint = `(${proxyHost}):(${proxyPort})`;
const isAddress = host => /^\[|^[0-9.]+$/.test(host);

// The router accepts the same hosts, see proxy_host in settings.uc.
function validHost(value) {
	const host = value.trim().replace(/^\[(.*)\]$/, '$1');
	if (host.includes(':')) {
		try {
			return !!new URL('http://[' + host + ']');
		} catch {
			return false;
		}
	}
	if (isAddress(host))
		return /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/.test(host);
	const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
	return host.length <= 253 && new RegExp(`^(?:${label}\\.)+(?!\\d)${label}$`, 'i').test(host);
}

function proxyParts(kind, host, port, username = '', password = '', name = '') {
	if (+port < 1 || +port > 65535 || !!username !== !!password || !validHost(host))
		return null;
	return { kind: kind.toLowerCase().replace('socks5h', 'socks5'), host, port, username, password, name: name.trim().slice(0, 80) };
}

function decodeLogin(value) {
	try {
		return decodeURIComponent(value);
	} catch {
		// Sellers do not always escape a percent sign.
		return value;
	}
}

// Sellers use links, curl commands and plain strings. A plain string has no proxy type.
function parseProxy(value) {
	const command = /^curl\s/i.test(value.trim());
	const text = command ? /\s(?:-x|--proxy)[\s=]*(.*)$/.exec(value)?.[1].trim() ?? '' : value.trim();
	// Credentials in a separate curl option would be lost.
	if (command && /\s(?:-U|--proxy-user)[\s=]/.test(value))
		return null;
	const link = new RegExp(String.raw`(?:^|[\s"'=])(https?|socks5h?):\/\/(?:([^\s/?#\\:]*):([^\s/?#\\]*)@)?` +
		String.raw`${proxyEndpoint}(?:\/?(?=$|[\s"'])|:([^\[\]:/]*)(?:\[.*)?$)`, 'i').exec(text);
	// A name can follow the port only in links with credentials.
	if (link && (link[6] === undefined || link[2] !== undefined)) {
		const [, kind, username = '', password = '', host, port, name] = link;
		return proxyParts(kind, host, port, decodeLogin(username), decodeLogin(password), name);
	}

	const [, kind = '', plain] = /^(?:(https?|socks5h?):\/\/)?(.*)$/i.exec(text) ?? [];
	if (!plain || /\s/.test(plain))
		return null;
	const body = plain.replace(/:?\[?https?:\/\/.*$/i, '');
	const match = pattern => new RegExp('^' + pattern + '$', 'i').exec(body);
	const last = match('([^:/]+):([^:]+):' + proxyEndpoint);
	let parts = match(proxyEndpoint + String.raw`(?::([^:/]+):(.+))?`) || match(proxyEndpoint + '@([^:/]+):(.+)');
	// "user.name:12345:203.0.113.5:8080" also looks like a host with a port. The IP address decides.
	if (parts && !(last && isAddress(last[3]) && !isAddress(parts[1])))
		return proxyParts(kind, ...parts.slice(1));
	parts = match(String.raw`([^:/?#\\]+):([^/?#\\]+)@` + proxyEndpoint);
	if (parts)
		return proxyParts(kind, parts[3], parts[4], decodeLogin(parts[1]), decodeLogin(parts[2]));
	return last && proxyParts(kind, last[3], last[4], last[1], last[2]);
}

// Otherwise a missing password looks like a wrong address.
function loginOnly(value) {
	return new RegExp(`^(?:[a-z0-9]+://)?(?:${proxyEndpoint}:[^:/@]+:?|[^:/@]+:?@${proxyEndpoint})/?$`, 'i').test(value.trim());
}

const proxyCard = () => document.querySelector('.dx-personal-proxies .dx-card');

function drawEditor(ui) {
	const formOf = card => card.querySelector('.dx-proxy-form');
	return redrawCard(proxyCard, ui.draw, previous => {
		const wasOpen = !!formOf(previous);
		return next => wasOpen !== !!formOf(next) ? [formOf(next) || next.firstElementChild] : [];
	});
}

function startEditor(ui, proxy) {
	ui.proxyEdit = {
		id: '', revision: '', name: '', kind: 'http', host: '', port: '', sni: '',
		...proxy, mode: proxy ? 'manual' : 'link', url: '', linkKind: '', username: '', password: '',
		auth: proxy?.authenticated ? 'keep' : 'none'
	};
	ui.setError('proxy_preview');
	ui.setError('proxy_save:' + ui.proxyEdit.id);
	const opening = drawEditor(ui);
	const name = document.getElementById('dx-proxy-name');
	if (!name) return;
	name.focus({ preventScroll: true });
	const form = name.form;
	if (!opening)
		return form.scrollIntoView({ block: 'nearest' });
	// scrollIntoView cannot see below the card's animated clipping edge.
	const card = form.closest('.dx-card');
	const style = getComputedStyle(form);
	const top = parseFloat(style.scrollMarginTop);
	const bottom = parseFloat(style.scrollMarginBottom);
	const reveal = () => {
		if (!form.isConnected) return;
		const rect = form.getBoundingClientRect();
		const edge = Math.min(rect.bottom, card.getBoundingClientRect().bottom);
		const delta = Math.min(rect.top - top, edge + bottom - window.innerHeight);
		if (delta > 0) window.scrollBy(0, Math.ceil(delta));
		if (opening.playState === 'running') requestAnimationFrame(reveal);
	};
	requestAnimationFrame(reveal);
}

function secretField(input, title, disabled) {
	const toggle = buttonControl('', () => {
		const reveal = input.type === 'password';
		input.type = reveal ? 'text' : 'password';
		toggle.setAttribute('aria-label', (reveal ? 'Скрыть ' : 'Показать ') + title);
		toggle.classList.toggle('dx-revealed', reveal);
	}, disabled, 'dx-proxy-eye');
	toggle.setAttribute('aria-label', 'Показать ' + title);
	toggle.setAttribute('aria-controls', input.id);
	return E('div', { class: 'dx-proxy-secret' }, [input, toggle]);
}

function proxyEditor(draft, busy, ui) {
	const link = draft.mode === 'link';
	const saveKey = 'proxy_save:' + draft.id;
	const save = ui.action(saveKey, 'Сохранить', null, busy, 'Сохраняем…', { variant: 'primary' });
	save.type = 'submit';
	const inputs = {};
	const feedback = E('div', { class: 'dx-proxy-feedback', role: 'status' }, [
		...(draft.result ? [proxyResult(draft.resultKind, draft.result)] : []),
		...ui.errors('proxy_preview', saveKey)
	]);
	const reset = () => {
		delete draft.result;
		ui.setError('proxy_preview');
		ui.setError(saveKey);
		if (!feedback.hasChildNodes())
			return;
		const card = feedback.closest('.dx-card');
		const resize = heightMotion(card);
		feedback.replaceChildren();
		resize?.(card);
	};
	const field = (key, title, placeholder, type = 'text', options = {}) => {
		const input = inputs[key] = E('input', {
			class: 'dx-input', id: 'dx-proxy-' + key, type, placeholder, spellcheck: 'false',
			autocomplete: type === 'password' ? 'new-password' : 'off', ...options
		});
		input.disabled = busy;
		input.value = draft[key] ?? '';
		input.addEventListener('input', () => {
			draft.dirty = true;
			draft[key] = input.value;
			input.setCustomValidity('');
			if (key !== 'name') {
				reset();
				if (!link)
					draft.url = '';
			}
		});
		const [label] = labeled(title, input);
		const control = type === 'password' ? secretField(input, 'пароль', busy) : input;
		return E('div', { class: 'dx-row dx-proxy-field' }, [label, control]);
	};
	const change = values => {
		reset();
		Object.assign(draft, values, { dirty: true });
		drawEditor(ui);
	};
	const fromLink = () => {
		const parts = parseProxy(draft.url);
		if (!parts)
			return null;
		const { name, ...proxy } = parts;
		return { ...proxy, kind: proxy.kind || draft.linkKind, auth: proxy.username ? 'set' : 'none', sni: '' };
	};
	const modes = segments('Способ добавления прокси', [['link', 'Вставить'], ['manual', 'Вручную']],
		draft.mode, mode => {
			const parts = link ? fromLink() : null;
			change({ mode, ...parts, kind: parts?.kind || draft.kind });
		}, { key: 'proxy_mode_', disabled: () => busy });
	const rows = [
		E('div', { class: 'dx-row dx-proxy-modes' }, modes),
		field('name', 'Название', 'Например, Мой прокси', 'text', { maxlength: 80 })
	];
	if (link) {
		rows.push(field('url', 'Строка прокси', 'адрес:порт:логин:пароль', 'text', { autocapitalize: 'none', autocorrect: 'off', maxlength: 4096, required: '' }));
		const hint = E('div', { class: 'dx-note', role: 'status' });
		const type = E('div', { class: 'dx-row dx-proxy-field dx-proxy-kind' }, [
			E('span', { class: 'dx-label' }, 'Тип'),
			segments('Тип прокси', proxyTypes, draft.linkKind, linkKind => change({ linkKind }),
				{ key: 'proxy_kind_', disabled: () => busy })
		]);
		const describe = () => {
			const parts = parseProxy(draft.url);
			const kind = parts?.kind;
			hint.textContent = parts ? [...(kind ? [proxyTypeName[kind]] : []), parts.host + ':' + parts.port,
				parts.username ? 'С авторизацией' : 'Без авторизации'].join(' · ') :
				loginOnly(draft.url) ? 'Указан логин без пароля. Добавь пароль после двоеточия' :
				draft.url.trim() ? 'Не удалось распознать прокси. Нужны адрес и порт, например proxy.example.com:8080' :
					'Подойдет и ссылка http://, https:// или socks5://';
			hint.classList.toggle('dx-proxy-invalid', !!draft.url.trim() && !parts);
			const hidden = !parts || !!kind;
			if (type.hidden !== hidden) {
				const card = type.closest('.dx-card');
				const resize = heightMotion(card);
				type.hidden = hidden;
				resize?.(card);
			}
			return parts;
		};
		inputs.url.addEventListener('input', () => {
			const name = describe()?.name;
			// Replace only an empty name or the one taken from the previous string.
			if (name && (!draft.name.trim() || draft.name === draft.linkName))
				inputs.name.value = draft.name = draft.linkName = name;
		});
		describe();
		rows.push(hint, type);
	} else {
		rows.push(E('div', { class: 'dx-row dx-proxy-field' }, control('Тип', proxyTypes, draft.kind,
			kind => change({ kind, url: '' }), busy, 'dx-proxy-type')));
		rows.push(E('div', { class: 'dx-proxy-endpoint' }, [
			field('host', 'Адрес', 'IP-адрес или домен', 'text', { maxlength: 253, required: '' }),
			field('port', 'Порт', draft.kind === 'socks5' ? '1080' : draft.kind === 'https' ? '443' : '8080',
				'number', { min: 1, max: 65535, step: 1, inputmode: 'numeric', required: '' })
		]));
		if (draft.kind === 'https')
			rows.push(field('sni', 'Имя в сертификате (SNI)', 'По умолчанию: адрес прокси', 'text', { maxlength: 253 }));
		const auth = compactSwitch('Авторизация', 'dx-proxy-auth', draft.auth !== 'none', busy, enabled =>
			change({ auth: enabled ? 'set' : 'none', username: '', password: '', url: '' }));
		rows.push(E('div', { class: 'dx-row' }, labeled('Авторизация', auth)));
		if (draft.auth === 'keep')
			rows.push(actionRow('Используются сохраненные логин и пароль',
				actionButton('Заменить', () => change({ auth: 'set' }), busy)));
		if (draft.auth === 'set')
			rows.push(field('username', 'Логин', 'Логин прокси', 'text', { maxlength: 1024, required: '' }),
				field('password', 'Пароль', 'Пароль прокси', 'password', { maxlength: 1024, required: '' }));
	}
	const payload = testing => {
		const name = inputs.name.value.trim();
		inputs.name.setCustomValidity(!testing && !name ? 'Укажи название прокси' : '');
		const parts = link ? fromLink() : draft;
		const needsSni = parts?.kind === 'https' && !parts.sni?.trim() &&
			(parts.host.includes(':') || /^[0-9.]+$/.test(parts.host.trim()));
		if (link) {
			inputs.url.setCustomValidity(!parts ? loginOnly(draft.url) ? 'Добавь пароль прокси' :
				'Вставь строку или ссылку с адресом и портом прокси' : !parts.kind ? 'Выбери тип прокси' :
				needsSni ? 'Для HTTPS по IP перейди в режим «Вручную» и укажи имя в сертификате' : '');
		} else {
			inputs.host.setCustomValidity(parts.host.trim() && !validHost(parts.host) ? 'Укажи IP-адрес или домен прокси' : '');
			inputs.sni?.setCustomValidity(needsSni ? 'Укажи имя в сертификате прокси' :
				parts.sni?.trim() && (isAddress(parts.sni.trim()) || !validHost(parts.sni)) ? 'Укажи домен из сертификата' : '');
		}
		if (!form.reportValidity() || !parts)
			return null;
		const { auth, kind, username, password } = parts;
		return {
			id: draft.id, revision: draft.revision, name: name || 'Прокси', auth, kind,
			host: parts.host.trim(), port: Number(parts.port),
			...(kind === 'https' ? { sni: (parts.sni ?? '').trim() } : {}),
			...(auth === 'set' ? { username, password } : {})
		};
	};
	const test = ui.action('proxy_preview', 'Проверить', async () => {
		const data = payload(true);
		if (!data) return;
		ui.setError(saveKey);
		await ui.run('proxy_preview', data, '', { refresh: false, settle: reply => {
			draft.result = reply.proxy;
			draft.resultKind = data.kind;
		} });
	}, busy, 'Проверяем…');
	const cancel = actionButton('Отмена', () => {
		reset();
		ui.proxyEdit = null;
		drawEditor(ui);
	}, busy);
	const form = E('form', { class: 'dx-proxy-form', autocomplete: 'off', novalidate: '' }, [
		...rows, feedback,
		E('div', { class: 'dx-row dx-inline-actions dx-proxy-actions' }, [test, cancel, save])
	]);
	form.addEventListener('submit', event => {
		event.preventDefault();
		const data = payload(false);
		if (data && !busy && !ui.busy)
			ui.saveProxy(data);
	});
	return form;
}

function proxyResult(kind, result) {
	const reason = result.connect === 407 ? 'Проверь логин и пароль' :
		result.proxy_verify_error ? 'Проверь сертификат прокси' :
		({ 5: 'Не удалось определить адрес прокси', 7: 'Не удалось подключиться', 28: 'Время ожидания истекло',
			97: 'Проверь настройки SOCKS5' })[result.exit] || 'Нет ответа от проверочного сервиса';
	const summary = result.ok ? [result.ip, result.loc, result.ms + ' мс'].filter(Boolean).join(' · ') : reason;
	const details = [
		kind === 'socks5' ? 'SOCKS5 ' + (result.socks_reply ?? (result.exit === 97 ? '· ошибка рукопожатия' : '—')) :
			'CONNECT ' + (result.connect || '—'),
		'HTTP ' + (result.code || '—'), ...(result.ip ? ['IP ' + result.ip] : []),
		...(result.loc ? ['loc ' + result.loc] : []), ...(result.colo ? ['colo ' + result.colo] : []),
		result.ms + ' мс',
		...(result.proxy_verify_error ? ['Сертификат прокси: ошибка проверки'] : []),
		...(result.exit ? ['curl ' + result.exit] : [])
	].join(' · ');
	const status = row(result.ok ? 'Прокси работает' : 'Проверка не прошла', summary, dot(result.ok ? 'good' : 'bad'));
	status.title = details;
	status.classList.add('dx-proxy-result');
	return status;
}

function personalProxies(data, busy, ui) {
	const disabled = busy || !L.hasViewPermission();
	const proxies = data.proxies ?? [];
	const rows = proxies.flatMap(proxy => {
		const endpoint = proxy.host.includes(':') && !proxy.host.startsWith('[') ? '[' + proxy.host + ']' : proxy.host;
		const result = ui.proxyResults.get(proxy.id);
		const checked = result?.revision === proxy.revision;
		const references = proxy.references ?? [];
		return [
			E('div', { class: 'dx-row dx-proxy-row' }, [
				described(proxy.name, [
					proxyTypeName[proxy.kind] + ' · ' + endpoint + ':' + proxy.port,
					...(proxy.sni && proxy.sni !== proxy.host ? ['SNI · ' + proxy.sni] : [])
				]),
				E('div', { class: 'dx-inline-actions' }, [
					ui.action('proxy_test:' + proxy.id, 'Проверить', () => ui.testProxy(proxy), disabled || !!ui.proxyEdit, 'Проверяем…'),
					actionButton('Изменить', () => startEditor(ui, proxy), disabled || !!ui.proxyEdit),
					ui.action('proxy_delete:' + proxy.id, 'Удалить', () => ui.deleteProxy(proxy),
						disabled || !!ui.proxyEdit || !!references.length, 'Удаляем…', { variant: 'danger', icon: 'trash-2' })
				])
			]),
			...(references.length ? [E('ul', { class: 'dx-proxy-references dx-help' },
				references.map(ref => E('li', {}, [ref.label + (ref.active ? '' : ' (неактивно)')])))] : []),
			...(checked && ui.proxyEdit?.id !== proxy.id ? [proxyResult(proxy.kind, result)] : []),
			...(ui.proxyEdit?.id === proxy.id ? [proxyEditor(ui.proxyEdit, disabled, ui)] : []),
			...ui.errors('proxy_test:' + proxy.id, 'proxy_delete:' + proxy.id)
		];
	});
	rows.unshift(...ui.errors('proxy_restart'));
	if (ui.proxyEdit?.id === '')
		rows.push(proxyEditor(ui.proxyEdit, disabled, ui));
	const add = actionButton('Добавить', () => startEditor(ui), disabled, { icon: 'plus' });
	if (!ui.proxyEdit) {
		const hint = 'Добавь свой прокси, чтобы выбрать его на вкладке «Правила»';
		rows.unshift(listIntro(hint, add, proxies.length));
	}
	const block = section('Личные прокси', rows);
	block.classList.add('dx-personal-proxies');
	return block;
}

function connectionSettings(data, busy, ui) {
	const id = 'dx-xray-destination';
	const label = 'Использовать домен вместо IP-адреса';
	const enabled = data.xray.override_destination;
	const button = compactSwitch(label, id, enabled, busy || !L.hasViewPermission(),
		ui.setXrayDestination, { 'aria-describedby': id + '-help' });
	return section('Настройки подключения', [
		settingRow(label,
			'Если роутер распознает домен, он передает его серверу вместо IP-адреса. Это помогает приложениям вроде Claude на ПК работать через серверы без IPv6. Настройка действует на все маршруты Xray',
			button, { control: id, id: id + '-help', attributes: { 'aria-busy': String(ui.pending('xray_settings')) } }),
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
		ui.setError('proxy_restart');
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
			if (reply.state === 'restart_failed') {
				ui.setError('proxy_save:' + payload.id);
				ui.setError('proxy_restart', 'Прокси сохранен, но PassWall2 не перезапустился. Проверь работу VPN');
			}
			drawEditor(ui);
			if (reply.state === 'restart_failed' && ui.activeTab === 'servers')
				ui.panel.querySelector('[data-dx-error="proxy_restart"] button')?.focus();
			if (!staged && reply.state === 'done' && ui.data.xray?.override_destination === false &&
				await askOverride(ui.data.enabled))
				await saveXrayDestination(true, false);
		}
	};
	ui.testProxy = async proxy => {
		const { id, revision } = proxy;
		// The previous result stays visible during a new check, so the card does not jump twice.
		await ui.run('proxy_test', { id, revision }, '', { refresh: false, key: 'proxy_test:' + id, settle: reply => {
			if (reply.proxy)
				ui.proxyResults.set(id, reply.proxy);
			else
				ui.proxyResults.delete(id);
		} });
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
