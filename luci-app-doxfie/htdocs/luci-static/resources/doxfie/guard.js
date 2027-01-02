'use strict';
'require baseclass';
'require doxfie.api as dxApi';
'require doxfie.components as dxComponents';

const { section, settingRow, linkRow, dot, actionButton, buttonControl, confirmDialog, editInput,
	motionTiming, waitForMotion, actionRow, described, redrawCard, openTab, highlight } = dxComponents;
const { manage, overview, operationMessages } = dxApi;

function note(...content) {
	return E('span', { class: 'dx-help dx-description' }, content);
}

function guardData(ui) {
	return ui.data.management?.guard ?? { state: 'none', bot: { state: 'off' } };
}

// The router adds the date when the event was not today.
function atTime(time) {
	return time.includes(' ') ? time : 'в ' + time;
}

const protects = 'Kill switch закроет Claude, если VPN отключится или сменится страна';

function guardHint({ state, auto, country, checked, since, alarm }) {
	return {
		off: protects,
		none: 'Kill switch работает только через VPN. Выбери сервер для Claude',
		blocked: 'Kill switch закрыл Claude: сервер пропал из подписки. Выбери другой',
		unsaved: 'Чтобы изменить Kill switch, сначала сохрани правила',
		ok: 'Kill switch включен. ' + (auto ? 'При Автовыборе страна не проверяется' : !country ? 'Определяем страну сервера' :
			'Страна: ' + country + (checked ? ', проверено ' + atTime(checked) : '')),
		silent: 'Kill switch включен, но страну не удается проверить с ' + since,
		alarm: 'Claude закрыт: страна сменилась. Сейчас: ' + alarm?.country
	}[state];
}

// The switch works at once and changes the settings on the router. Unsaved changes on the page stay valid.
function moveDrafts(ui, reply, shared, enabled) {
	const { data } = ui;
	for (const config of [ui.configDraft, ui.presetBaseline]) {
		const entry = config?.presets.find(preset => preset.id === 'claude');
		if (!entry)
			continue;
		entry.strict = entry.expected_strict = enabled;
		if (config.revision === shared)
			config.revision = data.shunt?.shared?.revision;
	}
	for (const list of ui.listDrafts.values())
		for (let draft = list; draft; draft = draft.previous)
			if (draft.revision === reply.previous)
				draft.revision = reply.revision;
}

async function setProtection(ui, enabled) {
	const shared = ui.data.shunt?.shared?.revision;
	const reply = await ui.run('guard_set', { enabled, profile: ui.data.shunt?.id }, '');
	if (reply?.state !== 'done')
		return;
	moveDrafts(ui, reply, shared, enabled);
	ui.draw();
	ui.notify(enabled ? 'Kill switch включен' : 'Kill switch выключен');
}

async function guardClick(ui, locked) {
	const guard = guardData(ui);
	if (guard.state === 'alarm') {
		const { alarm, country, since } = guard;
		if (!await confirmDialog({ title: 'Сервер сменил страну',
			text: 'Раньше: ' + country + ', сейчас: ' + alarm.country + '. Claude закрыт с ' + since + ' и откроется сам, когда страна вернется',
			confirm: 'Разрешить', cancel: 'Закрыть', danger: true }))
			return;
		let reply;
		try {
			reply = await manage('guard_allow', { country: alarm.code });
			ui.setGuard((await overview(true)).guard);
			if (document.activeElement === document.body)
				document.getElementById('dx-guard')?.focus({ preventScroll: true });
		} catch {
			reply ??= { state: 'unknown' };
		}
		ui.notify(reply.state === 'done' ? 'Claude открыт. Новая страна: ' + alarm.country : reply.state === 'conflict' ?
			'Страна снова изменилась. Проверь ее еще раз' : operationMessages.unknown);
	} else if (guard.state === 'off') {
		setProtection(ui, true);
	} else if (locked) {
		ui.notify('Чтобы выключить Kill switch, сними замок с сервера');
	} else if (await confirmDialog({ title: 'Выключить Kill switch?',
		text: 'Claude сможет открыться без VPN или из другой страны', confirm: 'Выключить', danger: true }) && !ui.busy) {
		setProtection(ui, false);
	}
}

function guardButton(ui, withHint, { enabled, locked }) {
	// A rule that is only switched on in the draft does not exist on the router yet.
	const guard = enabled ? guardData(ui) : { state: 'unsaved' };
	const { state } = guard;
	const on = ['ok', 'silent', 'alarm', 'blocked'].includes(state);
	const button = buttonControl([], () => guardClick(ui, locked),
		['none', 'blocked', 'unsaved'].includes(state) || ui.busy || !L.hasViewPermission(),
		'dx-button dx-button-secondary dx-swap-icon dx-guard' + (on ? ' dx-guard-on' : '') +
			(state === 'alarm' ? ' dx-guard-alert' : state === 'silent' ? ' dx-guard-warn' : ''),
		{ id: 'dx-guard', 'aria-label': 'Kill switch для Claude', 'aria-busy': String(ui.pending('guard_set')),
			'aria-pressed': String(on) });
	const box = withHint(E('div', { class: 'dx-guard-box' }, [button]), button, 'dx-guard-help', guardHint(guard));
	ui.redrawGuardButton = () => {
		if (!box.isConnected)
			return;
		const focused = document.activeElement === button;
		box.replaceWith(guardButton(ui, withHint, { enabled, locked }));
		if (focused)
			document.getElementById('dx-guard')?.focus({ preventScroll: true });
	};
	return box;
}

// The section opens and closes together with the gap above it, so the page does not jump.
async function slideSection(element, shown) {
	const timing = motionTiming(element);
	if (!timing) {
		element.hidden = !shown;
		return;
	}
	element.hidden = false;
	const { marginTop } = getComputedStyle(element);
	const open = { height: element.offsetHeight + 'px', marginTop, opacity: 1 };
	const closed = { height: '0px', marginTop: '0px', opacity: 0 };
	element.classList.add('dx-guard-moving');
	element.animate(shown ? [closed, open] : [open, closed], { ...timing, duration: 320, fill: 'both' });
	await waitForMotion(element, false);
	element.hidden = !shown;
	element.classList.remove('dx-guard-moving');
	element.getAnimations().forEach(animation => animation.cancel());
}

// A section of its own: the support readout hides the shared status section.
function guardHome(ui) {
	const { state } = guardData(ui);
	const mounted = ui.panel.querySelector('[data-dx-guard-home]');
	const shown = state === 'alarm' || state === 'silent';
	// Keep the last text while the section closes.
	const alarm = shown ? state === 'alarm' : mounted?.dataset.dxGuardState === 'alarm';
	const element = section(alarm ? 'Требует внимания' : 'Claude', [linkRow(alarm ?
		['Claude закрыт', note('Откроется сам, когда страна вернется')] :
		['Проверка страны', note('Claude не закрыт. Роутер повторит проверку сам')], '#sites',
		E('span', { class: 'dx-value dx-guard-alarm' + (alarm ? '' : ' dx-guard-unknown') }, [
			...(alarm ? [E('span', { class: 'dx-button-icon dx-icon-triangle-alert', 'aria-hidden': 'true' })] : []),
			alarm ? 'Страна сменилась' : 'Нет ответа'
		]))]);
	element.classList.add('dx-guard-home');
	element.querySelector('a').addEventListener('click', event => {
		if (event.ctrlKey || event.metaKey || event.shiftKey)
			return;
		event.preventDefault();
		openTab('#sites', () => document.getElementById('dx-guard')?.closest('.dx-row'), 'center', highlight);
	});
	element.dataset.dxGuardHome = String(shown);
	element.dataset.dxGuardState = alarm ? 'alarm' : 'silent';
	element.hidden = !shown;
	if (mounted && mounted.dataset.dxGuardHome !== String(shown))
		queueMicrotask(() => { if (element.isConnected) slideSection(element, shown); });
	return element;
}

function telegramStepName(ui) {
	const { state } = guardData(ui).bot;
	return state === 'off' && ui.botForm ? 'form' : state === 'failed' ? 'form' : state;
}

// Changes the step with the card height animated, then focuses the main control.
function telegramStep(ui, change, focus) {
	const find = () => ui.panel.querySelector('[data-dx-bot-card] > .dx-card');
	change?.();
	const card = find()?.parentElement;
	if (!card)
		return;
	const focused = card.contains(document.activeElement) ? document.activeElement.id || true : null;
	redrawCard(find, () => card.replaceWith(telegramCard(ui)), () => next => [...next.children]);
	if (focus || focused)
		(document.getElementById(focus) ?? document.getElementById(focused))?.focus({ preventScroll: true });
}

function setBot(ui, bot) {
	ui.data.management.guard = { ...guardData(ui), bot };
}

async function connectBot(ui) {
	const guard = guardData(ui);
	telegramStep(ui, () => {
		ui.botError = '';
		setBot(ui, { state: 'checking' });
	});
	let reply;
	try {
		reply = await manage('telegram_connect', { token: ui.botToken.trim() });
	} catch {
		reply = { state: 'unknown' };
	}
	if (reply.state !== 'done') {
		telegramStep(ui, () => {
			ui.data.management.guard = { ...guard, bot: { state: 'off' } };
			ui.botForm = true;
			ui.botError = reply.message || operationMessages[reply.state] || operationMessages.unknown;
		}, 'dx-bot-token');
		return;
	}
	// The regular reading every 2.5 s continues from here.
	for (let attempt = 0; attempt < 30 && guardData(ui).bot.state === 'checking' && ui.panel.isConnected; attempt++) {
		await new Promise(resolve => window.setTimeout(resolve, 700));
		try {
			const latest = (await overview(true)).guard;
			if (guardData(ui).bot.state === 'checking')
				ui.setGuard(latest);
		} catch {}
	}
}

async function cancelBot(ui) {
	const linked = !['off', 'on'].includes(guardData(ui).bot.state);
	telegramStep(ui, () => {
		ui.botForm = false;
		ui.botToken = ui.botError = '';
		setBot(ui, { state: 'off' });
	}, 'dx-bot-connect');
	if (linked)
		try {
			await manage('telegram_cancel', {});
		} catch {}
}

function telegramRows(ui) {
	const { bot } = guardData(ui);
	const step = telegramStepName(ui);
	const locked = !L.hasViewPermission();
	const button = (id, title, onClick, disabled, options) => {
		const element = actionButton(title, onClick, disabled || locked, options);
		element.id = id;
		return element;
	};
	const cancel = () => cancelBot(ui);
	if (step === 'on')
		return [settingRow(E('span', { class: 'dx-guard-state' }, [dot(bot.undelivered ? 'bad' : 'good'), '@' + bot.name]),
			bot.undelivered ? 'Последнее сообщение не дошло' : 'Получатель: ' + (bot.user || 'без имени'),
			E('div', { class: 'dx-backup-actions' }, [
				ui.action('telegram_test', 'Отправить тест', () => ui.run('telegram_test', {}, 'Сообщение отправлено'),
					ui.busy || locked, 'Отправляем…'),
				ui.action('telegram_disconnect', 'Отключить', async () => {
					if (!await confirmDialog({ title: 'Отключить уведомления?',
						text: 'Токен бота удалится с роутера. Kill switch продолжит работать',
						confirm: 'Отключить', danger: true }))
						return;
					const reply = await ui.run('telegram_disconnect', {}, '');
					if (reply?.state === 'done')
						document.getElementById('dx-bot-connect')?.focus({ preventScroll: true });
				}, ui.busy || locked, 'Отключаем…')
			])), ...ui.errors('telegram_test', 'telegram_disconnect')];
	if (step === 'wait')
		return [settingRow('Нажми «Старт» в @' + bot.name, 'Так роутер узнает, кому писать', E('div', { class: 'dx-backup-actions' }, [
			actionButton('Отмена', cancel, locked),
			button('dx-bot-open', 'Открыть бота', () => window.open(bot.url, '_blank', 'noopener'), false, { variant: 'primary' })
		]))];
	if (step === 'form' || step === 'checking') {
		const checking = step === 'checking';
		const error = ui.botError || bot.error;
		const next = button('dx-bot-next', checking ? 'Проверяем…' : 'Продолжить', () => connectBot(ui),
			checking || !ui.botToken?.trim(), { variant: 'primary' });
		const input = editInput('dx-bot-token', 'Токен бота', ui.botToken ?? '', { type: 'password',
			placeholder: '1234567890:AAE…', autocomplete: 'new-password', ...(error ? { 'aria-describedby': 'dx-bot-error' } : {}) });
		input.disabled = checking || locked;
		input.addEventListener('input', () => {
			ui.botToken = input.value;
			next.disabled = !input.value.trim();
		});
		input.addEventListener('keydown', event => {
			if (event.key === 'Enter' && !next.disabled)
				next.click();
			else if (event.key === 'Escape')
				cancel();
		});
		return [
			E('div', { class: 'dx-row dx-guard-step' }, [described('Токен бота', [note('Создай бота в ',
				E('a', { class: 'dx-guard-link', href: 'https://t.me/BotFather', target: '_blank', rel: 'noopener' }, '@BotFather'),
				' и скопируй токен из его ответа')], { control: 'dx-bot-token' })]),
			E('div', { class: 'dx-guard-field' }, [input]),
			...(error && !checking ? [E('p', { class: 'dx-guard-error', id: 'dx-bot-error', role: 'alert' }, error)] : []),
			E('div', { class: 'dx-guard-buttons' }, [actionButton('Отмена', cancel, locked), next])
		];
	}
	return [actionRow('Роутер напишет, если Kill switch закроет Claude из-за смены страны',
		button('dx-bot-connect', 'Подключить', () => telegramStep(ui, () => { ui.botForm = true; }, 'dx-bot-token')))];
}

function telegramCard(ui) {
	const card = section('Уведомления в Telegram', telegramRows(ui));
	card.dataset.dxBotCard = '';
	return card;
}

function bindGuard(ui) {
	// Shows a background reading without redrawing the page and its unsaved changes.
	ui.setGuard = guard => {
		const previous = guardData(ui);
		if (!guard || !ui.data.management || JSON.stringify(guard) === JSON.stringify(previous))
			return;
		const update = () => { ui.data.management.guard = guard; };
		const linked = guard.bot.state === 'on' && previous.bot.state !== 'on';
		if (linked) {
			ui.botForm = false;
			ui.botToken = ui.botError = '';
		}
		if (ui.activeTab === 'service' && JSON.stringify(guard.bot) !== JSON.stringify(previous.bot))
			telegramStep(ui, update, { wait: 'dx-bot-open', failed: 'dx-bot-token' }[guard.bot.state]);
		else
			update();
		if (ui.activeTab === 'home')
			ui.panel.querySelector('[data-dx-guard-home]')?.replaceWith(guardHome(ui));
		else if (ui.activeTab === 'sites')
			ui.redrawGuardButton?.();
		if (linked)
			ui.notify('Telegram подключен');
	};
}

return baseclass.extend({ protects, guardButton, guardHome, telegramCard, bindGuard });
