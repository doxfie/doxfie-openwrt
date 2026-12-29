'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.support as dxSupport';
'require doxfie.routing as dxRouting';
'require doxfie.guard as dxGuard';
'require doxfie.subscription as dxSubscription';
'require doxfie.api as dxApi';

const {
	confirmDialog, section, emptyList, row, dot, linkRow, switchRow, localSwitch, actionRow,
	copyButton, copyText, settingRow
} = dxComponents;
const { supportCard } = dxSupport;
const { passwall, sitesAndServicesLabel } = dxRouting;
const { refreshSubscriptionButton } = dxSubscription;
const { readLogs, manage } = dxApi;

function logContent(text, onlyErrors) {
	return text || emptyList(onlyErrors ? 'В журнале нет ошибок' : 'Журнал пуст', { inline: true });
}

// The package revision matters only when the same version was rebuilt.
function versionLabel(version) {
	return version?.replace(/-r1$/, '') ?? '—';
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
			ui.redraw();
		} finally {
			file.value = '';
		}
	});
	const { management } = data;
	return [
		section('DoxfieVPN', [
			serviceAction('Версия ' + versionLabel(management.versions.doxfie),
				make('Проверить обновления', 'panel_check', '', 'Проверяем…')),
			...ui.errors('panel_check'),
			...panelUpdate(management, ui, disabled),
			...componentsUpdate(management, ui, disabled)
		]),
		updateSchedule(management, ui, disabled, make),
		...(data.support ? [supportCard(data.support, ui)] : []),
		dxGuard.telegramCard(ui),
		logCard(ui),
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
		section('Резервная копия', [
			settingRow('Настройки VPN', 'Серверы, правила и ключи доступа в одном файле',
				E('div', { class: 'dx-backup-actions' }, [
					ui.action('backup', 'Скачать', ui.downloadBackup, disabled, 'Читаем…', { icon: 'download' }),
					ui.action('restore', 'Восстановить', () => file.click(), disabled, 'Загружаем…', { icon: 'upload' })
				])),
			file,
			...ui.errors('backup'),
			...ui.errors('restore')
		]),
		section('Информация', [
			...Object.entries({ passwall: 'PassWall2', xray: 'Xray' }).map(([key, label]) =>
				row(label, versionLabel(data.management.versions[key]))),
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
			...(history.length ? [E('h3', {}, versionLabel(release.version))] : []),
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
		text: 'Версия ' + versionLabel(versions.doxfie) + ' → ' + versionLabel(update.version),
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
	}, disabled, 'Обновляем…', { icon: 'rotate-cw' });
	return [E('div', { class: 'dx-update' }, [
		E('div', { class: 'dx-update-version', role: 'status' }, [
			E('strong', {}, 'Доступна новая версия DoxfieVPN ' + versionLabel(update.version)), install
		]),
		...updateDetails(update, ui),
		...ui.errors('panel_update')
	])];
}

function updateNotice(before, after, panel) {
	const changed = key => before?.[key] && after?.[key] && before[key] !== after[key];
	const xray = changed('xray'), passwall = changed('passwall');
	if (xray && passwall)
		return 'Xray и PassWall2 обновлены';
	if (xray || passwall)
		return (xray ? 'Xray' : 'PassWall2') + ' обновлен';
	return panel ? 'DoxfieVPN обновлен' : '';
}

// A successful component check can have an empty installation plan.
async function runComponents(ui, following, panel) {
	const before = panel?.versions ?? ui.data.management.versions;
	const reply = await ui.run('components_update', {}, '', following ? {
		start: () => Promise.resolve({ state: 'running' })
	} : {});
	if (reply?.state === 'done')
		notifyUpdate(ui, before, panel);
}

function notifyUpdate(ui, before, panel) {
	if (panel) {
		const key = 'doxfie.lastPanelUpdate';
		const id = panel.versions.doxfie + '/' + panel.at;
		try {
			if (localStorage.getItem(key) === id)
				return;
			localStorage.setItem(key, id);
		} catch {}
	}
	const message = updateNotice(before, ui.data.management.versions, !!panel);
	if (message)
		ui.notify(message);
}

function continueComponents(ui) {
	const { components, panel_update: panel } = ui.data.management ?? {};
	const state = components?.state;
	if (!ui.busy && (state === 'pending' || state === 'running'))
		return runComponents(ui, state === 'running', panel);
	if (state === 'done' && panel)
		notifyUpdate(ui, panel.versions, panel);
}

function componentsUpdate(management, ui, disabled) {
	const { state, message } = management.components ?? {};
	if (ui.pending('components_update'))
		return [E('div', { class: 'dx-update', role: 'status' }, [
			E('strong', { class: 'dx-update-progress' }, 'Проверяем компоненты'),
			E('p', { class: 'dx-update-reason' },
				'Если потребуется обновление, VPN ненадолго прервется. Вкладку можно закрыть')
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
		E('div', { class: 'dx-row dx-log-actions' }, copyButton({
			action: 'log_copy', label: 'Скопировать журнал', success: 'Журнал скопирован', text: 'Скопировать',
			feedbackMs: 2000, disabled: ui.busy || !ui.logs?.length, copy: ui.copyLog
		}))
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

function updateDate(date, clock) {
	const [day, time] = date.split(', ');
	const today = clock?.date?.split(', ')[0];
	if (!today || !time)
		return date;
	if (day === today)
		return 'Сегодня в ' + time;
	// Compare calendar days on the router, independently of the browser's timezone.
	const [d, m, y] = today.split('.').map(Number);
	const yesterday = new Date(Date.UTC(y, m - 1, d - 1));
	return day === yesterday.toLocaleDateString('ru-RU', { timeZone: 'UTC' }) ? 'Вчера в ' + time : date;
}

function updateStatus(last, clock) {
	if (!last)
		return { tone: 'neutral', text: 'Еще не обновлялось' };
	const ok = last.state === 'done';
	const error = last.state === 'conflict' ? 'Есть несохраненные настройки' : 'Ошибка';
	const date = updateDate(last.date, clock);
	return {
		tone: ok ? 'good' : 'bad',
		text: ok ? date : error + ', ' + date[0].toLowerCase() + date.slice(1),
		title: [last.date, last.automatic ? 'Автоматически' : 'Вручную', ok ? 'Успешно' : error].join(' · ')
	};
}

function updateSource(label, status, button) {
	const line = row(label, status.text, dot(status.tone));
	line.classList.add('dx-update-source');
	const value = line.querySelector('.dx-value');
	if (status.title)
		value.title = status.title;
	if (status.tone === 'bad')
		value.classList.add('dx-update-failed');
	button.classList.add('dx-schedule-refresh');
	button.title = button.firstChild.textContent + ' · ' + label;
	button.setAttribute('aria-label', button.title);
	button.setAttribute('aria-busy', String(button.getAttribute('aria-disabled') === 'true'));
	line.append(button);
	return line;
}

// The router stores a schedule per source and keeps them all the same.
function commonSchedule(sources) {
	const all = Object.values(sources);
	const active = all.filter(source => source.enabled);
	const times = (active.length ? active : all).map(source => source.scheduled).sort();
	return { enabled: active.length > 0, scheduled: times[0] };
}

function updateSchedule({ auto_updates: sources, subscription, router_clock: clock }, ui, disabled, make) {
	const updates = [
		['subscription_refresh', 'Подписка', refreshSubscriptionButton(ui, disabled || !subscription?.refreshable, { label: 'Обновить', icon: null })],
		['presets_sync', sitesAndServicesLabel, make('Обновить', 'presets_sync', 'Правила проверены', 'Проверяем…')],
		['geo', 'Базы доменов и IP', make('Обновить', 'geo', 'Проверка баз завершена', 'Обновляем…')]
	];
	const rows = updates.flatMap(([id, label, button]) => {
		const missing = id === 'subscription_refresh' && !subscription?.refreshable;
		const status = missing ? { tone: 'neutral', text: 'Не добавлена' } : updateStatus(sources?.[id]?.last, clock);
		return [updateSource(label, status, button), ...ui.errors(id)];
	});
	if (!sources)
		return section('Обновления', rows);

	const saved = commonSchedule(sources);
	const item = { ...(ui.updateDraft ?? saved) };
	function changed() {
		syncTime();
		const dirty = item.enabled !== saved.enabled || item.scheduled !== saved.scheduled;
		ui.updateDraft = dirty ? { ...item } : null;
		ui.updateScheduleBar();
	}
	const time = E('input', { class: 'dx-input dx-update-time', id: 'dx-update-time', type: 'time',
		'aria-label': 'Время автообновления', required: '' });
	time.value = item.scheduled;
	time.disabled = disabled || !item.enabled;
	const field = dxComponents.touchField(time, 'dx-input dx-update-time');
	function syncTime() {
		if (field !== time)
			field.firstElementChild.textContent = time.value || '--:--';
	}
	syncTime();
	time.addEventListener('input', () => {
		item.scheduled = time.value;
		changed();
	});
	const toggle = localSwitch('Автообновление', item.enabled, enabled => {
		item.enabled = enabled;
		time.disabled = !enabled;
		if (!enabled && !item.scheduled)
			time.value = item.scheduled = saved.scheduled;
		changed();
	}, disabled, 'dx-update-auto');
	return section('Обновления', [
		...rows,
		settingRow('Автообновление', 'Каждый день по времени роутера' + (clock?.zone ? ' (' + clock.zone + ')' : ''),
			E('div', { class: 'dx-schedule-controls' }, [field, toggle]), { control: toggle.id })
	]);
}

function bindService(ui) {
	ui.saveSchedule = () => {
		if (!ui.updateDraft || !L.hasViewPermission())
			return;
		if (!document.getElementById('dx-update-time')?.reportValidity())
			return;
		return ui.run('updates_save', {
			items: Object.fromEntries(Object.keys(ui.data.management.auto_updates).map(id => [id, ui.updateDraft]))
		}, 'Расписание сохранено');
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
			const copy = ui.panel.querySelector('[data-dx-action="log_copy"]');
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
				ui.redraw(() => ui.panel.querySelector('[data-dx-error="logs"]')?.remove());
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
			const copy = ui.panel.querySelector('[data-dx-action="log_copy"]');
			if (copy)
				copy.disabled = ui.busy || !lines.length;
		} catch {
			if (!background && request === logRequest) {
				if (!ui.logs)
					ui.panel.querySelector('.dx-log')?.replaceChildren();
				ui.setError('logs', 'Не удалось прочитать журнал');
				const log = ui.panel.querySelector('.dx-log');
				if (log && !ui.panel.querySelector('[data-dx-error="logs"]'))
					ui.redraw(() => log.before(...ui.errors('logs')));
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
			return true;
		const log = ui.panel.querySelector('.dx-log');
		const selection = window.getSelection();
		if (!log || !selection) {
			ui.notify('Не удалось скопировать журнал');
			return false;
		}
		const range = document.createRange();
		range.selectNodeContents(log);
		selection.removeAllRanges();
		selection.addRange(range);
		ui.notify(window.matchMedia('(pointer: coarse)').matches ?
			'Журнал выделен. Нажми и удерживай текст, затем выбери «Скопировать»' :
			'Журнал выделен. Нажми Ctrl+C');
		return false;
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
			ui.redraw();
		}
	};

	ui.syncLogTimer = syncLogTimer;
	return syncLogTimer;
}

return baseclass.extend({ serviceTab, offerPanelUpdate, continueComponents, bindService });
