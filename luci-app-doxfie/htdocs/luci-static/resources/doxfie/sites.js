'use strict';
'require baseclass';
'require dom';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.presets as dxPresets';

const {
	row, section, emptyList, listIntro, checkDescription, heightMotion, motionAllowed, buttonControl, actionButton, editButton, editInput, editKeys, control, confirmDeleteList,
	restartWarning, confirmDialog, confirmRestart
} = dxComponents;
const { routeLabel, modeLabel, sitesAndServicesLabel, siteChoices, defaultTarget } = dxRouting;
const { presetIntro, presetRows, proxyOverrideWarning } = dxPresets;

function sites(data, ui) {
	const shunt = data.shunt;
	const summary = shunt ? row('Остальные сайты', routeLabel(shunt.fallback)) :
		row('Маршрут для сайтов', modeLabel(data));
	const sections = [];
	const rules = shunt?.shared && data.management;
	if (rules) {
		sections.push(section(sitesAndServicesLabel, [
			...(shunt.shared.auto_available ? [presetIntro()] : []),
			...presetRows(data, ui, false)
		]), listsSection(data, ui));
	}
	const routing = [summary];
	if (shunt?.fallback?.kind === 'direct')
		routing.push(E('p', { class: 'dx-note dx-help' }, 'Сайты без отдельных правил открываются без VPN'));
	sections.push(section('Маршрутизация', routing));
	if (rules)
		sections.push(geoCheck(data, ui));
	return sections;
}

const listHostname = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

function listEntry(input) {
	const text = input.trim().toLowerCase();
	if (!text || (text.length > 260 && !/^https?:\/\//.test(text)))
		return null;
	if (/^(geoip|geosite):[a-z0-9][a-z0-9._!-]{0,63}$/.test(text))
		return text;
	const ip = /^([a-f0-9:.]+)(?:\/(\d{1,3}))?$/.exec(text);
	if (ip && ip[1].includes(':')) {
		try {
			const address = new URL('http://[' + ip[1] + ']').hostname.slice(1, -1);
			return ip[2] == null ? address : +ip[2] <= 128 ? address + '/' + +ip[2] : null;
		} catch { return null; }
	}
	if (ip && /^(\d{1,3}\.){3}\d{1,3}$/.test(ip[1]) &&
		ip[1].split('.').every(part => +part <= 255 && String(+part) === part)) {
		return ip[2] == null ? ip[1] : +ip[2] <= 32 ? ip[1] + '/' + +ip[2] : null;
	}
	const explicit = /^(domain|full):(.+)$/.exec(text);
	let host;
	try {
		if (explicit) {
			host = explicit[2];
		} else {
			const url = new URL(text.includes('://') ? text : 'https://' + text);
			if (url.username || url.password || !['http:', 'https:'].includes(url.protocol))
				return null;
			host = url.hostname.replace(/\.$/, '');
		}
	} catch { return null; }
	return host.length <= 253 && listHostname.test(host) ? (explicit?.[1] ?? 'domain') + ':' + host : null;
}

function listTag(entry, remove, disabled) {
	const category = /^(geosite|geoip|full):/.exec(entry);
	const address = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d+)?$|^[0-9a-f]*:[0-9a-f:]+(?:\/\d+)?$/i.test(entry);
	const kind = category?.[1] || (address ? 'ip' : '');
	const value = category ? entry.slice(category[0].length) : entry.replace(/^domain:/, '');
	const button = buttonControl('×', remove, disabled, 'dx-list-tag-remove');
	button.setAttribute('aria-label', 'Удалить ' + entry.replace(/^domain:/, ''));
	return E('div', { class: 'dx-list-tag' }, [
		E('span', { class: 'dx-list-tag-value' }, kind ? [
			E('span', { 'data-kind': kind }, address ? 'IP' : category[0]), ' ', value
		] : value),
		button
	]);
}

// Keep the document tall enough to avoid scroll clamping at the bottom of the page.
// Release the temporary space as the user scrolls back up.
function holdListPosition(card) {
	const section = card.closest('.dx-lists');
	const root = document.scrollingElement;
	const slack = root.scrollHeight - root.clientHeight - root.scrollTop;
	if (slack >= card.offsetHeight)
		return;
	section.releaseListSpace?.();
	const top = section.getBoundingClientRect().top + root.scrollTop;
	let height = Math.max(0, root.scrollTop + root.clientHeight - top);
	const reserve = () => {
		const next = root.scrollTop + root.clientHeight - top;
		if (!section.isConnected || next <= section.lastElementChild.getBoundingClientRect().bottom - section.getBoundingClientRect().top) {
			section.releaseListSpace();
		} else if (next < height) {
			height = next;
			section.style.minHeight = height + 'px';
		}
	};
	section.releaseListSpace = () => {
		section.style.minHeight = '';
		window.removeEventListener('scroll', reserve);
		delete section.releaseListSpace;
	};
	section.style.minHeight = height + 'px';
	window.addEventListener('scroll', reserve, { passive: true });
}

const listLimit = 500;
const entryForms = new Intl.PluralRules('ru');
function entryCount(total) {
	const noun = { one: 'запись', few: 'записи' }[entryForms.select(total)] || 'записей';
	return total >= listLimit * .9 ? total + ' из ' + listLimit + ' записей' : total + ' ' + noun;
}

function listCard(data, ui, list) {
	const original = data.management.lists.find(item => item.id === list.id);
	const key = list.id || 'new';
	const action = 'list:' + key;
	const draft = ui.listDrafts.get(key);
	const current = draft ?? list;
	const view = ui.listView.get(key) ?? { search: '', input: '', open: false };
	ui.listView.set(key, view);
	const disabled = ui.busy || !L.hasViewPermission();
	const choices = siteChoices(data, !current.strict && !!data.shunt?.shared?.auto_available);
	if (current.target === '_blackhole')
		choices.unshift(['_blackhole', 'Доступ закрыт']);
	if (current.target === '_direct' || current.target === '_default')
		choices.unshift([current.target, current.target === '_direct' ? 'Напрямую' : 'Маршрут PassWall2']);
	if (current.target && !choices.some(([id]) => id === current.target))
		choices.push([current.target, 'Сервер недоступен']);
	const count = E('span', { class: 'dx-help dx-list-count' });
	const card = E('div', { class: 'dx-card dx-list-card', id: 'dx-list-' + key });
	const edit = (change, redraw = true) => {
		const next = ui.listDrafts.get(key) ?? {
			...current, entries: [...current.entries], revision: data.management.lists_revision
		};
		change(next);
		if (original && next.name === original.name && next.target === original.target &&
			next.entries.length === original.entries.length && next.entries.every((entry, i) => entry === original.entries[i]))
			ui.listDrafts.delete(key);
		else
			ui.listDrafts.set(key, next);
		if (redraw) {
			const resize = heightMotion(card);
			const scroll = entries.scrollTop;
			ui.draw();
			const updated = document.getElementById(card.id);
			if (updated && updated !== card) {
				resize?.(updated);
				updated.querySelector('.dx-list-entries').scrollTop = scroll;
			}
		}
	};
	const field = E('div', { class: 'dx-sub-field dx-list-name' });
	const titleId = 'dx-list-name-' + key;
	const display = E('span', { class: 'dx-sub-display' });
	const pencil = editButton('Редактировать название списка', () => startEdit(true), disabled);
	const showName = () => {
		display.textContent = (ui.listDrafts.get(key) ?? list).name || 'Новый список';
		display.title = display.textContent;
		field.replaceChildren(display, ...(L.hasViewPermission() ? [pencil] : []));
		target.setAttribute('aria-label', 'Сервер для списка «' + display.textContent + '»');
		toggle.setAttribute('aria-label', 'Записи списка «' + display.textContent + '»');
	};
	const startEdit = focus => {
		const previous = (ui.listDrafts.get(key) ?? list).name;
		const title = editInput(titleId, 'Название списка', previous, { maxlength: 40, placeholder: 'Название списка' });
		title.disabled = disabled;
		title.addEventListener('input', () => {
			edit(next => { next.name = title.value; }, false);
			syncTools();
		});
		title.addEventListener('blur', showName, { once: true });
		const finish = () => {
			title.blur();
			pencil.focus({ preventScroll: true });
		};
		editKeys(title, title, finish, () => {
			edit(next => { next.name = previous; }, false);
			syncTools();
			finish();
		});
		field.replaceChildren(title);
		if (focus) {
			title.focus({ preventScroll: true });
			title.setSelectionRange(title.value.length, title.value.length);
		}
	};

	const input = editInput('dx-list-input-' + key, 'Записи списка', view.input, {
		placeholder: window.matchMedia('(max-width: 540px)').matches ? 'example.com' : 'example.com, geosite:youtube, 192.0.2.0/24',
		autocapitalize: 'none', autocorrect: 'off'
	});
	input.disabled = disabled;
	const feedback = E('p', { class: 'dx-note dx-help dx-list-feedback', role: 'status' }, view.feedback || '');
	input.addEventListener('input', () => {
		view.input = input.value;
		view.feedback = feedback.textContent = '';
		input.setCustomValidity('');
	});
	// A single-line input strips newlines. Keep pasted domains separated.
	input.addEventListener('paste', event => {
		const text = event.clipboardData?.getData('text/plain');
		if (!text || !/[\r\n]/.test(text))
			return;
		event.preventDefault();
		input.setRangeText(text.replace(/[\r\n]+/g, ' '), input.selectionStart, input.selectionEnd, 'end');
		input.dispatchEvent(new Event('input'));
	});
	const add = () => {
		// Preserve commas inside a URL path or query while accepting comma-separated hosts.
		const values = view.input.trim().split(/\s+|,(?=https?:\/\/)/i).flatMap(token =>
			/^https?:\/\/[^/?#,]+[/?#]/i.test(token) ? [token] : token.split(',')).filter(Boolean);
		const parsed = values.map(listEntry);
		const unique = new Set([...current.entries, ...parsed]);
		if (!parsed.length || parsed.includes(null) || unique.size > listLimit) {
			input.setCustomValidity(unique.size > listLimit ? 'В списке может быть до 500 записей' :
				'Проверь домен, IP-адрес или код категории');
			input.reportValidity();
			return;
		}
		const duplicates = current.entries.length + parsed.length - unique.size;
		view.feedback = !duplicates ? '' : parsed.length === 1 ? 'Эта запись уже есть в списке' :
			'Пропущено повторов: ' + duplicates;
		if (unique.size === current.entries.length) {
			feedback.textContent = view.feedback;
			input.focus({ preventScroll: true });
			input.select();
			return;
		}
		view.input = '';
		view.search = '';
		edit(next => { next.entries = [...unique]; });
		document.getElementById(input.id)?.focus({ preventScroll: true });
	};
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			add();
		}
	});
	const search = E('input', { class: 'dx-input', type: 'search', placeholder: 'Поиск',
		'aria-label': 'Поиск по списку', value: view.search });
	const entries = E('div', { class: 'dx-list-entries' });
	const updateCount = found => {
		const total = current.entries.length;
		count.textContent = found == null ? entryCount(total) : 'Найдено ' + found + ' из ' + total;
	};
	const drawEntries = () => {
		const query = view.search.trim().toLowerCase();
		const filtered = current.entries.filter(entry => entry.toLowerCase().includes(query));
		updateCount(query ? filtered.length : null);
		dom.content(entries, filtered.length ? filtered.map(entry => listTag(entry,
			() => {
				view.feedback = '';
				edit(next => { next.entries = next.entries.filter(value => value !== entry); });
			}, disabled)) :
			[emptyList(query ? 'Совпадений нет' : 'В списке пока нет записей', { inline: true })]);
	};
	search.addEventListener('input', () => { view.search = search.value; drawEntries(); });
	if (view.open)
		drawEntries();
	const [, target] = control('Сервер', choices, current.target,
		value => edit(next => { next.target = value; }), disabled, 'dx-list-target-' + key, 'Выбрать сервер');
	const save = (remove, acceptRestart = false) => {
		const next = ui.listDrafts.get(key) ?? current;
		return ui.saveList({ ...next, id: list.id, name: next.name.trim(), remove, accept_restart: acceptRestart,
			revision: next.revision ?? data.management.lists_revision }, action, key);
	};
	const saveButton = ui.action(action, 'Сохранить', () => save(false), disabled, 'Сохраняем…', { variant: 'primary' });
	const cancelButton = actionButton('Отмена', async () => {
		if (!list.id) {
			const slot = card.closest('.dx-list-editor');
			const resize = heightMotion(slot);
			if (resize) {
				slot.inert = true;
				slot.style.height = '0px';
				await resize(slot)?.finished.catch(() => {});
			}
		}
		ui.listDrafts.delete(key);
		if (list.id)
			ui.listView.set(key, { open: view.open, input: '', search: '' });
		else
			ui.listView.delete(key);
		ui.setError(action);
		ui.draw();
		const focus = list.id ? document.getElementById(target.id) : ui.panel.querySelector('.dx-list-new');
		focus?.focus({ preventScroll: true });
	}, disabled);
	const remove = list.id && actionButton('Удалить список', async () => {
		const restart = !!data.enabled;
		if (await confirmDeleteList('«' + original.name + '»' + (restart ? '. ' + restartWarning : '')))
			save(true, restart);
	}, disabled, { variant: 'danger', className: 'dx-list-delete' });
	const actions = E('div', { class: 'dx-inline-actions' }, [cancelButton, saveButton]);
	const tools = E('div', { class: 'dx-row dx-list-tools dx-list-actions' }, [
		...(remove ? [remove] : []), actions
	]);
	const syncTools = () => {
		const dirty = ui.listDrafts.has(key);
		actions.hidden = !dirty;
		if (remove)
			remove.hidden = !view.open;
		const parent = dirty ? card : content;
		if (tools.parentElement !== parent)
			parent.append(tools);
		saveButton.disabled = disabled || !(ui.listDrafts.get(key)?.name.trim());
	};
	const content = E('div', { class: 'dx-list-content' }, [
		...(current.entries.length > 10 || view.search ? [E('div', { class: 'dx-row dx-list-search' }, [search])] : []),
		entries,
		E('div', { class: 'dx-row dx-search-tools dx-list-add' }, [input, actionButton('Добавить', add, disabled)]),
		feedback,
		...(current.strict ? [E('p', { class: 'dx-note' }, 'Пока VPN включен, недоступный сервер закрывает доступ по этому списку')] : []),
		...(ui.listWarnings.get(key)?.items ?? []).map(warning => E('p', { class: 'dx-note', role: 'status' },
			warning.value.replace(/^domain:/, '') + ' уже входит в правило «' + warning.name + '»')),
		...(ui.listWarnings.get(key)?.partial ? [E('p', { class: 'dx-note', role: 'status' },
			'Часть категорий не удалось сверить. Отдельный адрес можно проверить ниже')] : [])
	]);
	const body = E('div', { class: 'dx-list-body', id: 'dx-list-body-' + key }, [content]);
	const toggle = buttonControl('', () => {
		if (view.open)
			holdListPosition(card);
		view.open = !view.open;
		if (view.open && !entries.childElementCount)
			drawEntries();
		syncOpen();
	}, false, 'dx-list-toggle');
	toggle.setAttribute('aria-controls', body.id);
	toggle.append(E('span', { class: 'dx-chevron', 'aria-hidden': 'true' }));
	const caption = E('div', { class: 'dx-list-caption' }, [field]);
	const syncOpen = () => {
		toggle.setAttribute('aria-expanded', String(view.open));
		body.inert = !view.open;
		if (view.open)
			tools.prepend(count);
		else
			caption.append(count);
		updateCount(view.open && view.search.trim() ? entries.querySelectorAll('.dx-list-tag').length : null);
		syncTools();
	};
	card.append(E('div', { class: 'dx-row dx-list-head' }, [
		caption, target, toggle
	]), ...proxyOverrideWarning(data, current.target, ui), body, ...ui.errors(action));
	showName();
	if (!list.id && !current.name && L.hasViewPermission())
		startEdit(false);
	syncOpen();
	return card;
}

function geoCheck(data, ui) {
	const result = ui.geoResult;
	const disabled = ui.busy || !L.hasViewPermission();
	const input = E('input', { class: 'dx-input', value: ui.geoInput,
		placeholder: 'Домен, IP, geosite: или geoip:', 'aria-label': 'Домен, IP или код категории' });
	input.disabled = disabled;
	input.addEventListener('input', () => { ui.geoInput = input.value; input.setCustomValidity(''); });
	const lookup = (value, offset = 0, search = '') => {
		const entry = listEntry(value);
		if (!entry || entry.startsWith('full:') || entry.includes('/')) {
			input.setCustomValidity('Введи домен, IP-адрес или код категории.');
			input.reportValidity();
			return;
		}
		ui.geoInput = value;
		ui.run('geo_lookup', { value: entry, offset, search }, '', { refresh: false, key: 'geo_lookup' });
	};
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter') {
			event.preventDefault();
			lookup(input.value);
		}
	});
	const rows = [E('div', { class: 'dx-row dx-search-tools' }, [
		input, ui.action('geo_lookup', 'Проверить', () => lookup(input.value), disabled, 'Проверяем…')
	]), ...ui.errors('geo_lookup')];
	const selectList = value => {
		const lists = data.management.lists;
		const options = [['new', 'Новый список'], ...lists.map(list => [list.id, list.name])];
		const fields = control('Добавить в список', options, lists[0]?.id ?? 'new', () => {},
			disabled, 'dx-geo-list');
		return E('div', { class: 'dx-row dx-list-tools' }, [...fields, actionButton('Добавить', () => {
			ui.addEntryToList(fields[1].value, value);
		}, disabled)]);
	};
	if (result?.category) {
		const search = E('input', { class: 'dx-input', type: 'search', value: result.search,
			placeholder: 'Поиск по категории', 'aria-label': 'Поиск по категории' });
		const applySearch = () => lookup(result.category, 0, search.value);
		search.disabled = disabled;
		search.addEventListener('keydown', event => {
			if (event.key === 'Enter') {
				event.preventDefault();
				applySearch();
			}
		});
		rows.push(row(result.category, new Intl.NumberFormat('ru').format(result.total) + ' записей'));
		rows.push(E('div', { class: 'dx-row' }, [search, actionButton('Найти', applySearch, disabled)]));
		if (result.matched > 50 || result.offset) {
			rows.push(E('div', { class: 'dx-row dx-list-tools' }, [
				actionButton('Назад', () => lookup(result.category, result.offset - 50, result.search), disabled || result.offset === 0),
				E('span', { class: 'dx-value' }, result.offset + 1 + '–' + (result.offset + result.entries.length) +
					' из ' + result.matched),
				actionButton(result.offset ? 'Далее' : 'Показать остальные', () =>
					lookup(result.category, result.offset + 50, result.search), disabled || result.offset + 50 >= result.matched)
			]));
		}
		rows.push(selectList(result.category));
		rows.push(...result.entries.map(entry => row(entry, '')));
		if (!result.entries.length)
			rows.push(emptyList(result.search ? 'Совпадений нет' : 'В категории нет записей'));
	} else if (result?.route) {
		const route = result.route;
		const via = data.proxies?.some(proxy => proxy.id === route.target) ? 'Через прокси «' + route.name + '»' :
			route.kind === 'auto' ? 'Автовыбор' : route.kind === 'node' ? 'Через сервер «' + route.name + '»' :
			route.kind === 'disabled' ? 'VPN выключен' : route.kind === 'unknown' ? 'Маршрут не определен' :
			route.kind === 'blocked' ? 'Доступ закрыт' : route.rule ? 'Напрямую' : 'Напрямую по умолчанию';
		const source = { list: 'Список', preset: 'Пресет', passwall: 'Правило PassWall2' }[route.source];
		rows.push(row(result.value, via));
		rows.push(...proxyOverrideWarning(data, route.target, ui));
		if (route.rule)
			rows.push(row(source + ' «' + route.rule + '»', route.entry?.replace(/^domain:/, '') ?? ''));
		if (route.conditional)
			rows.push(E('p', { class: 'dx-note' }, 'Маршрут может зависеть от IP после DNS, устройства, порта или протокола'));
		if (result.categories.length)
			rows.push(E('div', { class: 'dx-row dx-list-tools' }, result.categories.map(category =>
				actionButton(category, () => lookup(category), disabled))));
		if (!route.rule)
			rows.push(selectList(listEntry(result.value)));
	}
	return section('Проверка маршрута и geo', rows);
}

function listsSection(data, ui) {
	const lists = data.management.lists;
	const create = ui.listDrafts.get('new');
	const add = actionButton('Добавить', () => ui.addEntryToList('new', null),
		ui.busy || !!create || !L.hasViewPermission(), { className: 'dx-list-new' });
	const hint = checkDescription('Выбери сервер для группы доменов', 'Объедини домены в список и выбери для них общий сервер');
	const block = section('Мои списки', [listIntro(hint, add, lists.length || create)]);
	block.classList.add('dx-lists');
	block.append(E('div', { class: 'dx-list-editor' }, create ? [listCard(data, ui, create)] : []),
		...lists.map(list => listCard(data, ui, list)));
	return block;
}

function bindLists(ui) {
	ui.listDrafts = new Map();
	ui.listView = new Map();
	ui.listWarnings = new Map();
	ui.geoInput = '';

	ui.addEntryToList = (key, value) => {
		const source = ui.data.management.lists.find(item => item.id === key);
		const draft = ui.listDrafts.get(key) ?? {
			...(source ?? { id: '', name: '', strict: false, target: defaultTarget(ui.data) }),
			entries: [...(source?.entries ?? [])], revision: ui.data.management.lists_revision
		};
		const duplicate = value && draft.entries.includes(value);
		if (value && !duplicate) {
			if (draft.entries.length >= listLimit) {
				ui.setError('list:' + key, 'В списке уже 500 записей.');
			} else {
				draft.entries.push(value);
			}
		}
		ui.listDrafts.set(key, draft);
		ui.listView.set(key, { input: '', ...ui.listView.get(key), search: '', open: true,
			feedback: duplicate ? 'Эта запись уже есть в списке' : '' });
		const slot = () => ui.panel.querySelector('.dx-list-editor');
		const resize = key === 'new' && heightMotion(slot());
		ui.draw();
		const editor = slot();
		if (resize && editor) {
			resize(editor);
			editor.firstElementChild?.classList.add('dx-tab-enter');
		}
		if (key === 'new')
			document.getElementById('dx-list-name-new')?.focus({ preventScroll: true });
		const head = document.getElementById('dx-list-target-' + key);
		if (head && (value || head.getBoundingClientRect().bottom > window.innerHeight - 80))
			head.scrollIntoView({ block: 'nearest', behavior: motionAllowed.matches ? 'smooth' : 'instant' });
	};
	ui.saveList = async (list, key, draftId) => {
		const payload = { ...list, profile: ui.data.shunt.id };
		const success = list.remove ? 'Список удален' : 'Список сохранен';
		let reply = await ui.run('list_save', payload, success, { key });
		if (reply?.state === 'list_overlap') {
			const examples = reply.warnings.slice(0, 4).map(warning =>
				warning.value.replace(/^domain:/, '') + ' уже входит в правило «' + warning.name + '»');
			if (!await confirmDialog({
				title: 'Некоторые записи уже используются',
				text: examples.join('. ') + '. При совпадении сработает первое правило',
				confirm: 'Сохранить список'
			}))
				return;
			payload.accept_overlap = true;
			reply = await ui.run('list_save', payload, success, { key });
		}
		if (reply?.state === 'list_restart_confirmation') {
			const accepted = list.remove ? await confirmDeleteList() : await confirmRestart('Сохранить список?');
			if (!accepted)
				return;
			reply = await ui.run('list_save', { ...payload, accept_restart: true }, success, { key });
		}
		if (reply?.state === 'done') {
			ui.listDrafts.delete(draftId);
			ui.listView.delete(draftId);
			ui.listWarnings.delete(draftId);
			if (reply.warnings?.length || reply.warnings_partial) {
				ui.listView.set(reply.id, { input: '', search: '', open: true });
				ui.listWarnings.set(reply.id, { items: reply.warnings ?? [], partial: reply.warnings_partial });
			}
			ui.geoResult = null;
			ui.draw();
		}
	};
}

return baseclass.extend({ sites, bindLists });
