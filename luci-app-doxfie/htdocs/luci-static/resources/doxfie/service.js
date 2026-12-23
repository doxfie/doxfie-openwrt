'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.support as dxSupport';
'require doxfie.routing as dxRouting';
'require doxfie.subscription as dxSubscription';
'require doxfie.api as dxApi';

const {
	confirmDialog, section, emptyList, row, dot, linkRow, switchRow, localSwitch, actionButton, actionRow,
	copyText
} = dxComponents;
const { supportCard } = dxSupport;
const { passwall, sitesAndServicesLabel } = dxRouting;
const { refreshSubscriptionButton } = dxSubscription;
const { readLogs, manage } = dxApi;

function logContent(text, onlyErrors) {
	return text || emptyList(onlyErrors ? 'В журнале нет ошибок' : 'Журнал пуст', { inline: true });
}

function serviceAction(description, button) {
	const entry = actionRow(description, button);
	entry.classList.add('dx-service-action');
	return entry;
}

function serviceTab(data, ui) {
	const disabled = ui.busy || !L.hasViewPermission();
	const make = (label, action, message, pending, confirmation) =>
		ui.action(action, label, async () => {
			if (!confirmation || await confirmDialog(confirmation))
				ui.run(action, {}, message);
		}, disabled, pending, { variant: confirmation?.danger ? 'danger' : 'secondary' });
	// The native file input is hidden; a button opens the file picker.
	const file = E('input', { type: 'file', accept: '.conf,.uci,.txt', hidden: '', tabindex: '-1', 'aria-hidden': 'true' });
	file.disabled = disabled;
	file.addEventListener('change', async () => {
		const selected = file.files[0];
		if (!selected)
			return;
		if (selected.size > 1048576) {
			file.value = '';
			ui.setError('restore', 'Файл больше 1 МБ, это не резервная копия Doxfie');
			ui.draw();
			return;
		}
		if (!await confirmDialog({
			title: 'Восстановить настройки из файла?',
			text: 'Текущие настройки VPN заменятся настройками из файла, VPN перезапустится',
			confirm: 'Восстановить', danger: true
		})) {
			file.value = '';
			return;
		}
		try {
			const backup = await selected.text();
			await ui.run('restore', { backup }, 'Резервная копия восстановлена');
		} catch {
			ui.setError('restore', 'Не удалось прочитать файл резервной копии');
			ui.draw();
		} finally {
			file.value = '';
		}
	});
	const { management } = data;
	return [
		section('DoxfieVPN', [
			serviceAction('Версия ' + (management.versions.doxfie ?? '—'),
				make('Проверить обновления', 'panel_check', '', 'Проверяем…')),
			...ui.errors('panel_check'),
			...panelUpdate(management, ui, disabled),
			...componentsUpdate(management, ui, disabled)
		]),
		updateSchedule(management, ui, disabled, make),
		section('Zapret', [
			...(data.management.zapret_installed ? [
				row('Состояние', data.zapret ? 'Запущен' : 'Остановлен', dot(data.zapret ? 'good' : 'neutral'))
			] : [
				serviceAction('Помогает открывать заблокированные сайты без VPN',
					make('Установить', 'zapret_install', 'Zapret установлен', 'Устанавливаем…'))
			]),
			...ui.errors('zapret_install'),
			...(data.management.zapret_page ? [linkRow('Открыть Zapret Manager', L.url('admin', 'services', data.management.zapret_page))] : []),
			...(data.zapret ? [
				row('Исключения DoxfieVPN', management.zapret_excluded ? 'Добавлены' : 'Не добавлены')
			] : [])
		]),
		...(data.support ? [supportCard(data.support, ui)] : []),
		logCard(ui),
		section('Резервная копия', [
			serviceAction('Настройки PassWall2, включая серверы и правила. Файл может содержать ключи доступа',
				ui.action('backup', 'Скачать', ui.downloadBackup, disabled, 'Готовим файл…')),
			...ui.errors('backup'),
			serviceAction('Заменить текущие настройки VPN данными из файла',
				ui.action('restore', 'Восстановить', () => file.click(), disabled, 'Восстанавливаем…')),
			file,
			...ui.errors('restore')
		]),
		section('Информация', [
			...Object.entries({ passwall: 'PassWall2', xray: 'Xray' }).map(([key, label]) =>
				row(label, data.management.versions[key] ?? '—')),
			linkRow('Инструкция', 'https://github.com/doxfie/doxfie-openwrt'),
			linkRow('Расширенные настройки PassWall2', passwall + '/settings')
		]),
		section('Сброс настроек', [
			serviceAction('Вернуть настройки VPN, которые были до установки DoxfieVPN',
				make('Сбросить', 'reset', 'Исходные настройки восстановлены', 'Сбрасываем…', {
					title: 'Сбросить настройки VPN?',
					text: 'Текущая конфигурация сохранится на роутере перед сбросом. VPN вернется к исходным настройкам',
					confirm: 'Сбросить', danger: true
				})),
			...ui.errors('reset')
		])
	];
}

function releaseNotes(update) {
	const history = update.history ?? [];
	return [update, ...history].filter(release => release.changes.length).map(release =>
		E('div', { class: 'dx-update-release' }, [
			...(history.length ? [E('h3', {}, release.version)] : []),
			E('ul', {}, release.changes.map(change => E('li', {}, change)))
		]));
}

function updateDetails(update, ui) {
	const notes = releaseNotes(update);
	if (!notes.length)
		return [];
	const content = E('div', { class: 'dx-list-content' }, notes);
	const { body, toggle } = dxComponents.disclosure('update-notes', content,
		ui.updateDetailsVersion === update.version, open => {
			ui.updateDetailsVersion = open ? update.version : null;
		});
	toggle.classList.add('dx-update-toggle');
	toggle.prepend('Что изменится');
	return [E('div', {}, [toggle, body])];
}

async function installPanelUpdate(ui, version) {
	const reply = await ui.run('panel_update', { version }, '');
	return reply?.state === 'done';
}

const reminderKey = 'doxfie.panelUpdateReminder';
const reminderDelay = 24 * 60 * 60 * 1000;

function updateDeferred(version) {
	try {
		const reminder = JSON.parse(localStorage.getItem(reminderKey));
		const remaining = reminder?.until - Date.now();
		return reminder?.version === version && remaining > 0 && remaining <= reminderDelay;
	} catch {
		return false;
	}
}

function remindLater(ui, version) {
	try {
		localStorage.setItem(reminderKey, JSON.stringify({ version, until: Date.now() + reminderDelay }));
		// Allow another prompt on a later redraw once the reminder expires.
		ui.offeredVersion = null;
	} catch {
		// Without storage the current view still remembers the dismissal.
	}
}

async function offerPanelUpdate(ui) {
	const { update, versions } = ui.data.management ?? {};
	if (!update || ui.offeredVersion === update.version || document.querySelector('.dx-modal') ||
		updateDeferred(update.version))
		return;
	ui.offeredVersion = update.version;
	const error = E('div', { class: 'dx-update-error', role: 'alert' });
	const installed = await confirmDialog({
		title: 'Доступно обновление DoxfieVPN',
		text: 'Версия ' + versions.doxfie + ' → ' + update.version,
		content: E('div', { class: 'dx-update', tabindex: '-1', role: 'region', 'aria-label': 'Изменения' }, [...releaseNotes(update), error]),
		cancel: 'Позже', confirm: 'Обновить', pending: 'Обновляем…',
		onCancelButton: () => remindLater(ui, update.version),
		onConfirm: async () => {
			error.textContent = '';
			if (await installPanelUpdate(ui, update.version))
				return true;
			error.textContent = ui.errorMessage('panel_update') || 'Не удалось обновить панель';
			return false;
		}
	});
	if (installed)
		window.location.reload();
}

function panelUpdate(management, ui, disabled) {
	const update = management.update;
	if (!update)
		return [
			...(ui.panelChecked ? [E('p', { class: 'dx-update', role: 'status' }, 'Установлена последняя версия')] : []),
			...ui.errors('panel_update')
		];

	const install = ui.action('panel_update', 'Обновить', async () => {
		if (await installPanelUpdate(ui, update.version))
			window.location.reload();
	}, disabled, 'Обновляем…');
	return [E('div', { class: 'dx-update' }, [
		E('div', { class: 'dx-update-version', role: 'status' }, [
			E('strong', {}, 'Доступна новая версия DoxfieVPN ' + update.version), install
		]),
		...updateDetails(update, ui),
		...ui.errors('panel_update')
	])];
}

// The panel is already new. Finish the release or follow a run started by the scheduler.
function runComponents(ui, following) {
	ui.notify('Обновляем Xray и PassWall2. VPN ненадолго прервется');
	return ui.run('components_update', {}, 'Xray и PassWall2 обновлены', following ? {
		start: () => Promise.resolve({ state: 'running' })
	} : {});
}

function continueComponents(ui) {
	const state = ui.data.management?.components?.state;
	if (!ui.busy && (state === 'pending' || state === 'running'))
		runComponents(ui, state === 'running');
}

function componentsUpdate(management, ui, disabled) {
	const { state, message } = management.components ?? {};
	if (ui.pending('components_update'))
		return [E('div', { class: 'dx-update', role: 'status' }, [
			E('strong', { class: 'dx-update-progress' }, 'Обновляем Xray и PassWall2'),
			E('p', { class: 'dx-update-reason' },
				'Обычно это занимает пару минут, VPN ненадолго прервется. Вкладку можно закрыть, роутер закончит обновление сам')
		])];
	if (state !== 'failed')
		return ui.errors('components_update');
	return [E('div', { class: 'dx-update' }, [
		E('div', { class: 'dx-update-version', role: 'status' }, [
			E('strong', {}, 'Xray и PassWall2 не обновлены'),
			ui.action('components_update', 'Повторить', () => runComponents(ui), disabled, 'Обновляем…')
		]),
		...(message ? [E('p', { class: 'dx-update-reason' }, message)] : [])
	])];
}

function logCard(ui) {
	const log = E('pre', { class: 'dx-log', tabindex: '0' }, [
		ui.logs ? logContent(ui.logs.join('\n'), ui.onlyErrors) : 'Загружаем журнал…'
	]);
	const content = E('div', { class: 'dx-list-content' }, [
		switchRow('Только ошибки', ui.onlyErrors, state => ui.showLogs(state), ui.busy, 'dx-log-errors'),
		...ui.errors('logs'), log,
		E('div', { class: 'dx-row' }, [
			actionButton('Скопировать', () => ui.copyLog(), ui.busy || !ui.logs?.length, { className: 'dx-log-copy' })
		])
	]);
	const label = E('span');
	const { body, toggle } = dxComponents.disclosure('logs', content, !!ui.logOpen, open => {
		ui.logOpen = open;
		sync();
		ui.syncLogTimer();
	});
	function sync() {
		label.textContent = ui.logOpen ? 'Свернуть журнал' : 'Показать журнал';
		if (ui.logOpen)
			window.requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
	}
	sync();
	toggle.classList.add('dx-link-row');
	toggle.prepend(label);
	return section('Журнал', [E('div', { class: 'dx-row dx-log-heading' }, [toggle]), body]);
}

function updateSchedule({ auto_updates: sources, subscription, router_clock: clock }, ui, disabled, make) {
	const items = ui.updateDraft ?? Object.fromEntries(Object.entries(sources ?? {}).map(([id, source]) =>
		[id, { enabled: source.enabled, scheduled: source.scheduled }]));
	const updates = [
		['subscription_refresh', 'Подписка', 'Список серверов из подписки',
			refreshSubscriptionButton(ui, disabled || !subscription?.refreshable, 'Обновить')],
		['presets_sync', sitesAndServicesLabel, 'Встроенные правила маршрутизации',
			make('Обновить', 'presets_sync', 'Правила проверены', 'Проверяем…')],
		['geo', 'Базы сайтов', 'Списки доменов и IP-адресов по категориям',
			make('Обновить', 'geo', 'Проверка баз завершена', 'Обновляем…')]
	];
	const managed = updates.filter(([id]) => sources?.[id]?.native);
	const transfer = managed.length ? actionButton('Перенести', () => {
		ui.updateDraft = items;
		ui.updateScheduleBar();
		transfer.hidden = true;
		document.getElementById('dx-auto-' + managed[0][0])?.focus({ preventScroll: true });
	}, disabled) : null;
	if (transfer)
		transfer.hidden = !!ui.updateDraft;
	function changed() {
		const dirty = Object.entries(items).some(([id, item]) =>
			item.enabled !== sources[id].enabled || item.scheduled !== sources[id].scheduled);
		ui.updateDraft = dirty ? items : null;
		if (transfer)
			transfer.hidden = dirty;
		ui.updateScheduleBar();
	}
	const rows = updates.flatMap(([id, label, description, button]) => {
		const source = sources?.[id];
		const item = items[id];
		const last = source?.last;
		const outcome = last?.state === 'done' ? 'успешно' : last?.state === 'conflict' ? 'есть несохраненные настройки' : 'ошибка';
		const hint = id === 'subscription_refresh' && !subscription?.refreshable ? 'Сначала добавь подписку' :
			source && !source.ready ? 'Обнови подписку вручную, чтобы включить расписание' : '';
		button.setAttribute('aria-label', button.firstChild.textContent + ' · ' + label);
		const fields = [
			E('div', { class: 'dx-schedule-title' }, [
				E('span', { class: 'dx-label' }, label), button
			]),
			E('span', { class: 'dx-help' }, description)
		];
		if (item) {
			const time = E('input', { class: 'dx-input', id: 'dx-time-' + id, type: 'time',
				'aria-label': 'Время обновления · ' + label, required: '' });
			time.value = item.scheduled;
			time.disabled = disabled || !item.enabled || !source.ready;
			time.addEventListener('input', () => {
				item.scheduled = time.value;
				changed();
			});
			const toggle = localSwitch('Автообновление · ' + label, item.enabled, enabled => {
				item.enabled = enabled;
				time.disabled = !enabled;
				if (!enabled && !item.scheduled)
					time.value = item.scheduled = source.scheduled;
				changed();
			}, disabled || !source.ready, 'dx-auto-' + id);
			fields.push(E('div', { class: 'dx-schedule-controls' }, [
				E('label', { class: 'dx-label', for: toggle.id }, 'Авто'), time, toggle
			]), E('span', { class: 'dx-help' }, last ? [
				`${last.date} · ${last.automatic ? 'авто' : 'вручную'} · `,
				E('span', { class: last.state === 'done' ? '' : 'dx-schedule-error' }, outcome)
			] : 'Еще не обновлялось'));
		}
		if (hint)
			fields.push(E('span', { class: 'dx-help' }, hint));
		return [E('div', { class: 'dx-row dx-schedule-row' }, fields), ...ui.errors(id)];
	});
	const names = managed.map(([, label]) => '«' + label + '»').join(', ');
	return section('Обновления', [
		...rows,
		...(sources ? [E('div', { class: 'dx-row dx-help' }, 'Ежедневно по времени роутера' +
			(clock?.zone ? ' (' + clock.zone + ')' : ''))] : []),
		...(transfer ? [serviceAction('Сейчас по расписанию PassWall2 — ' + names +
			'. При сохранении расписание перейдет в DoxfieVPN', transfer)] : [])
	]);
}

function bindService(ui) {
	ui.saveSchedule = () => {
		if (!ui.updateDraft || !L.hasViewPermission())
			return;
		for (const id of Object.keys(ui.updateDraft)) {
			const time = document.getElementById('dx-time-' + id);
			if (!time || !time.reportValidity())
				return;
		}
		return ui.run('updates_save', { items: ui.updateDraft }, 'Расписание сохранено');
	};
	let logRequest;
	ui.showLogs = async (onlyErrors, background) => {
		if (background && logRequest)
			return;
		// A manual filter change supersedes any pending read.
		const request = {};
		logRequest = request;
		const filterChanged = !!onlyErrors !== !!ui.onlyErrors;
		if (filterChanged) {
			ui.logs = null;
			const log = ui.panel.querySelector('.dx-log');
			if (log)
				log.textContent = 'Загружаем журнал…';
			const copy = ui.panel.querySelector('.dx-log-copy');
			if (copy)
				copy.disabled = true;
		}
		ui.onlyErrors = onlyErrors;
		try {
			const { lines } = await readLogs(onlyErrors);
			if (request !== logRequest)
				return;
			const log = ui.panel.querySelector('.dx-log');
			if (ui.errorMessage('logs')) {
				ui.setError('logs');
				ui.panel.querySelector('[data-dx-error="logs"]')?.remove();
			}
			const text = lines.join('\n');
			if (!log || (!filterChanged && text === ui.logs?.join('\n')))
				return;
			// Open each filter at the latest line, then follow only while at the end.
			const atEnd = !ui.logs || filterChanged || log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
			ui.logs = lines;
			log.replaceChildren(logContent(text, onlyErrors));
			if (atEnd)
				log.scrollTop = log.scrollHeight;
			const copy = ui.panel.querySelector('.dx-log-copy');
			if (copy)
				copy.disabled = ui.busy || !lines.length;
		} catch {
			if (!background && request === logRequest) {
				if (!ui.logs)
					ui.panel.querySelector('.dx-log')?.replaceChildren();
				ui.setError('logs', 'Не удалось прочитать журнал');
				const log = ui.panel.querySelector('.dx-log');
				if (log && !ui.panel.querySelector('[data-dx-error="logs"]'))
					log.before(...ui.errors('logs'));
			}
		} finally {
			if (request === logRequest)
				logRequest = null;
		}
	};
	// The log refreshes itself every 5 s while the Service tab is open and the page is visible.
	let logTimer = null;
	const syncLogTimer = () => {
		const open = ui.logOpen && ui.activeTab === 'service' && !!ui.data?.management && !ui.data.management.setup;
		if (open && !logTimer) {
			ui.showLogs(!!ui.onlyErrors);
			logTimer = window.setInterval(() => {
				if (!document.hidden && !ui.busy)
					ui.showLogs(!!ui.onlyErrors, true);
			}, 5000);
		} else if (!open && logTimer) {
			window.clearInterval(logTimer);
			logTimer = null;
			logRequest = null;
		}
	};
	ui.copyLog = async () => {
		const text = (ui.logs ?? []).join('\n');
		if (await copyText(text, ui.panel))
			return ui.notify('Журнал скопирован');
		const log = ui.panel.querySelector('.dx-log');
		const selection = window.getSelection();
		if (!log || !selection)
			return ui.notify('Не удалось скопировать журнал');
		const range = document.createRange();
		range.selectNodeContents(log);
		selection.removeAllRanges();
		selection.addRange(range);
		ui.notify(window.matchMedia('(pointer: coarse)').matches ?
			'Журнал выделен. Нажми и удерживай текст, затем выбери «Скопировать».' :
			'Журнал выделен. Нажми Ctrl+C.');
	};
	ui.downloadBackup = async () => {
		if (!await confirmDialog({
			title: 'Скачать настройки VPN?',
			text: 'Файл содержит ссылку подписки, ключи VPN и пароли прокси. Храни его в закрытом месте',
			confirm: 'Скачать'
		}))
			return;
		const result = await ui.run('backup', {}, '', { refresh: false });
		if (result?.state !== 'done')
			return;
		try {
			const { contents } = await manage('backup_read', {});
			if (!contents)
				throw new Error('Empty backup');
			const url = URL.createObjectURL(new Blob([contents], { type: 'text/plain' }));
			const anchor = E('a', { href: url, download: 'doxfie-passwall2.conf' });
			anchor.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
			ui.notify('Резервная копия готова');
		} catch {
			ui.setError('backup', 'Не удалось скачать резервную копию');
			ui.draw();
		}
	};

	ui.syncLogTimer = syncLogTimer;
	return syncLogTimer;
}

return baseclass.extend({ serviceTab, offerPanelUpdate, continueComponents, bindService });
