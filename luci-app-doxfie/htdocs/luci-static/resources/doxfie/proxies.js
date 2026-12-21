'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';

const {
	labeled, control, buttonControl, actionButton, actionRow, listIntro, segments, row, dot, switchButton, switchMotion, heightMotion, section, confirmDialog, connectionWarning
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

function drawEditor(ui) {
	const card = () => document.querySelector('.dx-personal-proxies .dx-card');
	const previous = card();
	const wasOpen = !!previous?.querySelector('.dx-proxy-form');
	const resize = heightMotion(previous);
	ui.draw();
	const next = card();
	if (!next || !resize) return;
	const form = next.querySelector('.dx-proxy-form');
	if (wasOpen !== !!form)
		(form || next.firstElementChild)?.classList.add('dx-tab-enter');
	return resize(next);
}

function startEditor(ui, proxy) {
	ui.proxyEdit = {
		id: '', revision: '', name: '', kind: 'http', host: '', port: '', sni: '',
		...proxy, mode: proxy ? 'manual' : 'link', url: '', username: '', password: '',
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
		feedback.replaceChildren();
	};
	const field = (key, title, placeholder, type = 'text', options = {}) => {
		const input = inputs[key] = E('input', {
			class: 'dx-input', id: 'dx-proxy-' + key, type, placeholder, spellcheck: 'false',
			autocomplete: type === 'password' ? 'new-password' : 'off', ...options
		});
		input.disabled = busy;
		input.value = draft[key] ?? '';
		input.addEventListener('input', () => {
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
		Object.assign(draft, values);
		drawEditor(ui);
	};
	const fromLink = () => {
		const parts = parseProxyUrl(draft.url);
		if (!parts)
			return null;
		return { ...parts, auth: parts.username ? 'set' : 'none', sni: '' };
	};
	const modes = segments('Способ добавления прокси', [['link', 'По ссылке'], ['manual', 'Вручную']],
		draft.mode, mode => {
			const parts = link ? fromLink() : null;
			change({ mode, ...parts });
		}, { key: 'proxy_mode_', disabled: () => busy });
	const rows = [
		E('div', { class: 'dx-row dx-proxy-modes' }, modes),
		field('name', 'Название', 'Например, Мой прокси', 'text', { maxlength: 80 })
	];
	if (link) {
		rows.push(field('url', 'Ссылка', 'socks5://логин:пароль@адрес:порт', 'text', { inputmode: 'url', autocapitalize: 'none', autocorrect: 'off', maxlength: 4096, required: '' }));
		const hint = E('div', { class: 'dx-note', role: 'status' });
		const describe = () => {
			const parts = fromLink();
			hint.textContent = parts ? [proxyTypeName[parts.kind], parts.host + ':' + parts.port,
				parts.username ? 'С авторизацией' : 'Без авторизации'].join(' · ') :
				draft.url.trim() ? 'Проверь ссылку. Укажи тип, адрес и порт, например http://proxy.example.com:8080' :
					'Поддерживаются HTTP, HTTPS и SOCKS5';
			hint.classList.toggle('dx-proxy-invalid', !!draft.url.trim() && !parts);
		};
		inputs.url.addEventListener('input', describe);
		describe();
		rows.push(hint);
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
		const auth = switchButton('Авторизация', { id: 'dx-proxy-auth', 'aria-checked': String(draft.auth !== 'none') }, true);
		auth.disabled = busy;
		auth.addEventListener('click', () => {
			const animate = switchMotion(auth);
			change({ auth: draft.auth === 'none' ? 'set' : 'none', username: '', password: '', url: '' });
			const next = document.getElementById(auth.id);
			next?.focus({ preventScroll: true });
			if (next) animate?.(next);
		});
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
		if (link)
			inputs.url.setCustomValidity(!parts ? 'Укажи ссылку на HTTP, HTTPS или SOCKS5 прокси с портом' :
				needsSni ? 'Для HTTPS по IP перейди в режим «Вручную» и укажи имя в сертификате' : '');
		else if (inputs.sni)
			inputs.sni.setCustomValidity(needsSni ? 'Укажи имя в сертификате прокси' : '');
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
		reset();
		const reply = await ui.run('proxy_preview', data, '', { refresh: false });
		if (ui.proxyEdit === draft && reply?.proxy) {
			draft.result = reply.proxy;
			draft.resultKind = data.kind;
			ui.draw();
		}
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
				E('div', { class: 'dx-proxy-address' }, [
					E('div', { class: 'dx-label' }, [proxy.name]),
					E('div', { class: 'dx-help' }, [proxyTypeName[proxy.kind] + ' · ' + endpoint + ':' + proxy.port]),
					...(proxy.sni && proxy.sni !== proxy.host ? [E('div', { class: 'dx-help' }, 'SNI · ' + proxy.sni)] : [])
				]),
				E('div', { class: 'dx-inline-actions' }, [
					ui.action('proxy_test:' + proxy.id, 'Проверить', () => ui.testProxy(proxy), disabled || !!ui.proxyEdit, 'Проверяем…'),
					actionButton('Изменить', () => startEditor(ui, proxy), disabled || !!ui.proxyEdit),
					ui.action('proxy_delete:' + proxy.id, 'Удалить', () => ui.deleteProxy(proxy),
						disabled || !!ui.proxyEdit || !!references.length, 'Удаляем…', { variant: 'danger' })
				])
			]),
			...(references.length ? [E('ul', { class: 'dx-proxy-references dx-help' },
				references.map(ref => E('li', {}, [ref.label + (ref.active ? '' : ' (неактивно)')])))] : []),
			...(checked && ui.proxyEdit?.id !== proxy.id ? [proxyResult(proxy.kind, result)] : []),
			...(ui.proxyEdit?.id === proxy.id ? [proxyEditor(ui.proxyEdit, disabled, ui)] : []),
			...ui.errors('proxy_test:' + proxy.id, 'proxy_delete:' + proxy.id)
		];
	});
	if (ui.proxyEdit?.id === '')
		rows.push(proxyEditor(ui.proxyEdit, disabled, ui));
	const add = actionButton('Добавить', () => startEditor(ui), disabled);
	if (!ui.proxyEdit) {
		const hint = 'Добавь свой прокси, чтобы выбрать его на вкладке «Сайты»';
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
			'Если роутер распознает домен, он передает его серверу вместо IP-адреса. Это помогает приложениям вроде Claude на ПК работать через серверы без IPv6. Настройка действует на все маршруты Xray'),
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
			drawEditor(ui);
			if (!staged && reply.state === 'done' && ui.data.xray?.override_destination === false &&
				await askOverride(ui.data.enabled))
				await saveXrayDestination(true, false);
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
