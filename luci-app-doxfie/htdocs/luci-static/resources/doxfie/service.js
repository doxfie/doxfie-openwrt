'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.support as dxSupport';
'require doxfie.routing as dxRouting';
'require doxfie.subscription as dxSubscription';
'require doxfie.api as dxApi';

const {
	confirmDialog, section, emptyList, connectionWarning, row, dot, linkRow, switchRow, actionButton,
	copyText
} = dxComponents;
const { supportCard } = dxSupport;
const { passwall } = dxRouting;
const { refreshSubscriptionButton } = dxSubscription;
const { readLogs, manage } = dxApi;

function logContent(text, onlyErrors) {
	return text || emptyList(onlyErrors ? 'В журнале нет ошибок' : 'Журнал пуст', { inline: true });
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
	const log = E('pre', { class: 'dx-log', tabindex: '0' }, [ui.logs ? logContent(ui.logs.join('\n'), ui.onlyErrors) : 'Загружаем журнал…']);
	// Latest lines are at the end of the log.
	window.requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
	return [
		section('Сервис', [
			E('div', { class: 'dx-row dx-service-grid' }, [
				make('Перезапустить VPN', 'restart', 'VPN перезапущен', 'Перезапускаем…', {
					title: 'Перезапустить VPN?', text: connectionWarning, confirm: 'Перезапустить'
				}),
				make('Проверить обновления', 'panel_check', '', 'Проверяем…'),
				make('Обновить базы сайтов', 'geo', 'Обновление баз завершилось', 'Обновляем…'),
				make('Обновить пресеты', 'presets_sync', 'Пресеты проверены', 'Проверяем…')
			]),
			...ui.errors('restart', 'geo', 'panel_check', 'presets_sync'),
			...panelUpdate(data.management, ui, disabled)
		]),
		...(data.management.auto_updates ? [updateSchedule(data.management, ui, disabled)] : []),
		section('Zapret', [
			...(data.management.zapret_installed ? [
				row('Состояние', data.zapret ? 'Запущен' : 'Остановлен', dot(data.zapret ? 'good' : 'neutral'))
			] : [
				E('p', { class: 'dx-row dx-help dx-zapret-intro' }, 'Помогает открывать заблокированные сайты без VPN'),
				E('div', { class: 'dx-row' }, [
					make('Установить Zapret', 'zapret_install', 'Zapret установлен', 'Устанавливаем…')
				])
			]),
			...ui.errors('zapret_install'),
			...(data.management.zapret_page ? [linkRow('Открыть Zapret Manager', L.url('admin', 'services', data.management.zapret_page))] : []),
			...(data.zapret ? [
				row('Исключения DoxfieVPN в Zapret', data.management.zapret_excluded ? 'Добавлены' : 'Проверь настройки')
			] : [])
		]),
		...(data.support ? [supportCard(data.support, ui)] : []),
		section('Журнал', [
			switchRow('Только ошибки', ui.onlyErrors, state => ui.showLogs(state), ui.busy, 'dx-log-errors'),
			...ui.errors('logs'),
			log,
			E('div', { class: 'dx-row dx-inline-actions' }, [
				actionButton('Скопировать', () => ui.copyLog(), ui.busy || !ui.logs?.length, { className: 'dx-log-copy' })
			])
		]),
		section('Резервная копия', [
			E('div', { class: 'dx-row dx-inline-actions dx-fill' }, [
				ui.action('backup', 'Скачать настройки', ui.downloadBackup, disabled, 'Готовим файл…'),
				ui.action('restore', 'Восстановить из файла…', () => file.click(), disabled, 'Восстанавливаем…', { variant: 'danger' }),
				make('Сбросить настройки', 'reset', 'Исходные настройки восстановлены', 'Сбрасываем…', {
					title: 'Сбросить настройки VPN?',
					text: 'Настройки вернутся к состоянию до настройки DoxfieVPN. Текущая конфигурация сохранится на роутере перед сбросом',
					confirm: 'Сбросить', danger: true
				}),
				file
			]),
			...ui.errors('backup', 'restore', 'reset')
		]),
		section('Информация', [
			...Object.entries({ doxfie: 'DoxfieVPN', passwall: 'PassWall2', xray: 'Xray' }).map(([key, label]) =>
				row(label, data.management.versions[key] ?? '—')),
			linkRow('Инструкция', 'https://github.com/doxfie/doxfie-openwrt'),
			linkRow('Расширенные настройки PassWall2', passwall + '/settings')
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

	return [E('div', { class: 'dx-update' }, [
		E('p', { class: 'dx-update-version', role: 'status' }, [
			E('strong', {}, 'Доступна новая версия DoxfieVPN ' + update.version),
			E('span', { class: 'dx-help' }, 'Установлена ' + management.versions.doxfie)
		]),
		...updateDetails(update, ui),
		E('div', {}, [ui.action('panel_update', 'Обновить', async () => {
			if (await installPanelUpdate(ui, update.version))
				window.location.reload();
		}, disabled, 'Обновляем…')]),
		...ui.errors('panel_update')
	])];
}

function updateSchedule({ auto_updates: sources, subscription, router_clock: clock }, ui, disabled) {
	const items = ui.updateDraft ?? Object.fromEntries(Object.entries(sources).map(([id, source]) =>
		[id, { enabled: source.enabled, scheduled: source.scheduled }]));
	const labels = { subscription_refresh: 'Подписка', presets_sync: 'Пресеты', geo: 'Базы сайтов' };
	const rows = Object.entries(labels).map(([id, label]) => {
		const item = items[id];
		const source = sources[id];
		const time = E('input', { class: 'dx-input', type: 'time', 'aria-label': 'Время обновления: ' + label });
		const toggle = E('input', { type: 'checkbox', 'aria-label': 'Автообновление: ' + label });
		const title = E('span', {}, label);
		time.value = item.scheduled;
		time.disabled = disabled || !item.enabled;
		toggle.checked = item.enabled;
		toggle.disabled = disabled;
		toggle.addEventListener('change', () => {
			item.enabled = toggle.checked;
			time.disabled = !item.enabled;
			ui.updateDraft = items;
		});
		time.addEventListener('change', () => {
			item.scheduled = time.value;
			ui.updateDraft = items;
		});
		const last = source.last;
		const outcome = last?.state === 'done' ? 'успешно' : last?.state === 'conflict' ? 'есть несохранённые настройки' : 'ошибка';
		const canImport = id === 'subscription_refresh' && !source.ready && subscription.refreshable;
		const hint = !source.ready && !canImport ? 'Сначала добавь подписку' :
			source.native ? 'Сейчас по расписанию PassWall2' : '';
		return E('div', { class: 'dx-row dx-schedule-row' }, [
			title, time, toggle,
			E('span', { class: 'dx-help dx-schedule-history' }, [
				last ? `${last.date} · ${last.automatic ? 'авто' : 'вручную'} · ${outcome}` : 'Попыток пока не было',
				...(hint ? [E('span', {}, hint)] : [])
			]),
			...(canImport ? [E('div', { class: 'dx-schedule-import' }, refreshSubscriptionButton(ui, disabled))] : [])
		]);
	});
	const save = ui.action('updates_save', 'Сохранить расписание', async () => {
		for (const item of Object.values(items)) {
			if (!item.scheduled) {
				ui.setError('updates_save', 'Укажи время для каждого обновления.');
				ui.draw();
				return;
			}
		}
		const reply = await ui.run('updates_save', { items }, 'Расписание сохранено');
		if (reply?.state === 'done') {
			ui.updateDraft = null;
			ui.draw();
		}
	}, disabled, 'Сохраняем…');
	return section('Автоматические обновления', [
		...rows,
		...ui.errors('subscription_refresh', 'updates_save'),
		E('div', { class: 'dx-row dx-schedule-actions' }, [
			E('span', { class: 'dx-help' }, clock?.zone ?
				'Ежедневно по времени роутера (' + clock.zone + ')' : 'Ежедневно по времени роутера'),
			save
		])
	]);
}

function bindService(ui) {
	let logRequest;
	ui.showLogs = async (onlyErrors, background) => {
		if (background && logRequest)
			return;
		// A manual filter change supersedes any pending read.
		const request = {};
		logRequest = request;
		const filterChanged = !!onlyErrors !== !!ui.onlyErrors;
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
		const open = ui.activeTab === 'service' && !!ui.data?.management && !ui.data.management.setup;
		if (open && !logTimer) {
			ui.showLogs(ui.onlyErrors, true);
			logTimer = window.setInterval(() => {
				if (!document.hidden && !ui.busy)
					ui.showLogs(ui.onlyErrors, true);
			}, 5000);
		} else if (!open && logTimer) {
			window.clearInterval(logTimer);
			logTimer = null;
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

	return syncLogTimer;
}

return baseclass.extend({ serviceTab, offerPanelUpdate, bindService });
