'use strict';
'require baseclass';
'require dom';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.presets as dxPresets';

const {
	row, section, emptyList, listIntro, checkDescription, heightMotion, motionAllowed, buttonControl, actionButton, editButton, editInput, editKeys, control, confirmDeleteList,
	confirmDialog, confirmRestart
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
	if (rules)
		routing.push(...geoCheck(data, ui));
	sections.push(section(rules ? 'Правила и категории' : 'Маршрутизация', routing));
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

function tagValue(entry, compact = false) {
	const category = /^(geosite|geoip|full):/.exec(entry);
	const address = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d+)?$|^[0-9a-f]*:[0-9a-f:]+(?:\/\d+)?$/i.test(entry);
	const kind = category?.[1] || (address ? 'ip' : '');
	const value = category ? entry.slice(category[0].length) : entry.replace(/^domain:/, '');
	return E('span', { class: 'dx-list-tag-value' }, kind ? [
		E('span', { 'data-kind': kind }, address ? 'IP' : category[0]), compact ? '' : ' ', value
	] : value);
}

function listTag(entry, remove, disabled) {
	const button = buttonControl('×', remove, disabled, 'dx-list-tag-remove');
	button.setAttribute('aria-label', 'Удалить ' + entry.replace(/^domain:/, ''));
	return E('div', { class: 'dx-list-tag' }, [tagValue(entry), button]);
}

function disclosure(key, content, open, onChange) {
	const body = E('div', { class: 'dx-list-body', id: 'dx-list-body-' + key }, [content]);
	const toggle = buttonControl([E('span', { class: 'dx-chevron', 'aria-hidden': 'true' })], () => {
		setOpen(body.inert);
		onChange(!body.inert);
	}, false, 'dx-list-toggle', { 'aria-controls': body.id });
	function setOpen(expanded) {
		toggle.setAttribute('aria-expanded', String(expanded));
		body.inert = !expanded;
	}
	setOpen(open);
	return { body, toggle };
}

const listLimit = 500;
const entryForms = new Intl.PluralRules('ru');
function entryCount(total, limited = true) {
	const noun = { one: 'запись', few: 'записи' }[entryForms.select(total)] || 'записей';
	const number = new Intl.NumberFormat('ru').format(total);
	return limited && total >= listLimit * .9 ? number + ' из ' + listLimit + ' записей' : number + ' ' + noun;
}

function listCard(data, ui, list) {
	const original = data.management.lists.find(item => item.id === list.id);
	const key = list.id || list.key;
	const action = 'list:' + key;
	const draft = ui.listDrafts.get(key);
	let current = draft ?? list;
	const view = ui.listView.get(key) ?? { search: '', input: '', open: false };
	ui.listView.set(key, view);
	const disabled = ui.busy || !L.hasViewPermission();
	if (draft?.remove) {
		const undo = actionButton('Вернуть', () => {
			if (draft.previous)
				ui.listDrafts.set(key, draft.previous);
			else
				ui.listDrafts.delete(key);
			ui.updateSitesBar();
			ui.draw();
		}, disabled);
		return E('div', { class: 'dx-card dx-list-card' }, [
			E('div', { class: 'dx-row' }, [E('span', { class: 'dx-label' }, 'Будет удален список «' + list.name + '»'), undo])
		]);
	}
	const choices = siteChoices(data, !current.strict && !!data.shunt?.shared?.auto_available);
	if (current.target === '_blackhole')
		choices.unshift(['_blackhole', 'Доступ закрыт']);
	if (current.target === '_direct' || current.target === '_default')
		choices.unshift([current.target, current.target === '_direct' ? 'Напрямую' : 'Маршрут PassWall2']);
	if (current.target && !choices.some(([id]) => id === current.target))
		choices.push([current.target, 'Сервер недоступен']);
	const count = E('span', { class: 'dx-help dx-list-count' });
	const card = E('div', { class: 'dx-card dx-list-card', id: 'dx-list-' + key });
	const edit = change => {
		const next = ui.listDrafts.get(key) ?? {
			...current, entries: [...current.entries], revision: data.management.lists_revision
		};
		change(next);
		if (original && next.name === original.name && next.target === original.target &&
			next.entries.length === original.entries.length && next.entries.every((entry, i) => entry === original.entries[i]))
			ui.listDrafts.delete(key);
		else
			ui.listDrafts.set(key, next);
		current = ui.listDrafts.get(key) ?? list;
		ui.updateSitesBar();
	};
	const field = E('div', { class: 'dx-sub-field dx-list-name' });
	const titleId = 'dx-list-name-' + key;
	const display = E('span', { class: 'dx-input dx-sub-link dx-sub-display' });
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
		const title = editInput(titleId, 'Название списка', previous, {
			class: 'dx-input dx-sub-link', maxlength: 40, placeholder: 'Название списка'
		});
		title.disabled = disabled;
		title.addEventListener('input', () => {
			edit(next => { next.name = title.value; });
		});
		title.addEventListener('blur', showName, { once: true });
		const finish = () => {
			title.blur();
			pencil.focus({ preventScroll: true });
		};
		editKeys(title, title, finish, () => {
			edit(next => { next.name = previous; });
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
		view.input = input.value = '';
		view.search = search.value = '';
		updateEntries([...unique]);
		input.focus({ preventScroll: true });
	};
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			add();
		}
	});
	const search = E('input', { class: 'dx-input', type: 'search', placeholder: 'Поиск',
		'aria-label': 'Поиск по списку', value: view.search });
	const searchRow = E('div', { class: 'dx-row dx-list-search' }, [search]);
	const entries = E('div', { class: 'dx-list-entries' });
	const addButton = actionButton('Добавить', add, disabled);
	addButton.addEventListener('mousedown', event => {
		if (event.button === 0 && document.activeElement === input)
			event.preventDefault();
	});
	// Keep the input mounted and focused while editing the draft.
	const updateEntries = values => {
		const resize = heightMotion(card);
		const scroll = entries.scrollTop;
		edit(next => { next.entries = values; });
		feedback.textContent = view.feedback;
		drawEntries();
		entries.scrollTop = scroll;
		resize?.(card);
	};
	const updateCount = found => {
		const total = current.entries.length;
		count.textContent = found == null ? entryCount(total) : 'Найдено ' + found + ' из ' + total;
	};
	const drawEntries = () => {
		searchRow.hidden = current.entries.length <= 10 && !view.search;
		const query = view.search.trim().toLowerCase();
		const filtered = current.entries.filter(entry => entry.toLowerCase().includes(query));
		updateCount(query ? filtered.length : null);
		dom.content(entries, filtered.length ? filtered.map(entry => listTag(entry,
			() => {
				view.feedback = '';
				updateEntries(current.entries.filter(value => value !== entry));
			}, disabled)) :
			[emptyList(query ? 'Совпадений нет' : 'В списке пока нет записей', { inline: true })]);
	};
	search.addEventListener('input', () => { view.search = search.value; drawEntries(); });
	if (view.open)
		drawEntries();
	const [, target] = control('Сервер', choices, current.target,
		value => {
			const resize = heightMotion(card);
			const scroll = entries.scrollTop;
			edit(next => { next.target = value; });
			ui.draw();
			const updated = document.getElementById(card.id);
			if (updated && updated !== card) {
				resize?.(updated);
				updated.querySelector('.dx-list-entries').scrollTop = scroll;
			}
		}, disabled, 'dx-list-target-' + key, 'Выбрать сервер');
	const remove = actionButton('Удалить список', async () => {
		const name = current.name.trim() || 'Новый список';
		if (!await confirmDeleteList('«' + name + '»' + (list.id ? ' будет удален при сохранении изменений' : ' не будет создан')))
			return;
		if (list.id) {
			ui.listDrafts.set(key, { ...list, revision: current.revision ?? data.management.lists_revision,
				remove: true, previous: ui.listDrafts.get(key) });
		} else {
			ui.listDrafts.delete(key);
			ui.listView.delete(key);
		}
		ui.updateSitesBar();
		ui.draw();
	}, disabled, { variant: 'danger', className: 'dx-list-delete' });
	const tools = E('div', { class: 'dx-row dx-list-tools dx-list-actions' }, [remove]);
	const content = E('div', { class: 'dx-list-content' }, [
		searchRow,
		entries,
		E('div', { class: 'dx-row dx-search-tools dx-list-add' }, [input, addButton]),
		feedback,
		...(current.strict ? [E('p', { class: 'dx-note' }, 'Пока VPN включен, недоступный сервер закрывает доступ по этому списку')] : []),
		...(ui.listWarnings.get(key)?.items ?? []).map(warning => E('p', { class: 'dx-note', role: 'status' },
			warning.value.replace(/^domain:/, '') + ' уже входит в правило «' + warning.name + '»')),
		...(ui.listWarnings.get(key)?.partial ? [E('p', { class: 'dx-note', role: 'status' },
			'Часть категорий не удалось сверить. Отдельный адрес можно проверить ниже')] : [])
	]);
	content.append(tools);
	const { body, toggle } = disclosure(key, content, view.open, open => {
		view.open = open;
		if (view.open && !entries.childElementCount)
			drawEntries();
		syncOpen();
	});
	const caption = E('div', { class: 'dx-list-caption' }, [field]);
	const syncOpen = () => {
		if (view.open)
			tools.prepend(count);
		else
			caption.append(count);
		updateCount(view.open && view.search.trim() ? entries.querySelectorAll('.dx-list-tag').length : null);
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

async function revealGeo(element) {
	if (!element)
		return;
	await Promise.allSettled(element.getAnimations().map(animation => animation.finished));
	if (!element.isConnected || element.inert)
		return;
	const shell = element.closest('.dx-shell');
	const nav = shell.querySelector('.dx-nav');
	const bar = shell.querySelector('.dx-route-actions');
	const bottom = !bar.hidden ? bar.getBoundingClientRect().top :
		getComputedStyle(nav).position === 'fixed' ? nav.getBoundingClientRect().top : window.innerHeight;
	const area = element.getBoundingClientRect();
	const extra = Math.min(area.bottom - bottom + 12, area.top - 12);
	if (extra > 0)
		window.scrollBy({ top: extra, behavior: motionAllowed.matches ? 'smooth' : 'instant' });
}

function geoCheck(data, ui) {
	const result = ui.geoResult;
	const disabled = ui.busy || !L.hasViewPermission();
	const input = editInput('dx-geo-input', 'Домен, IP или код категории', ui.geoInput, {
		placeholder: window.matchMedia('(max-width: 440px)').matches ? 'Домен или IP' : 'Домен, IP, geosite: или geoip:',
		autocapitalize: 'none', autocorrect: 'off'
	});
	input.disabled = disabled;
	const output = E('div', { class: 'dx-list-content', 'aria-live': 'polite' }, ui.errors('geo_lookup'));
	const panel = E('div', { class: 'dx-list-body dx-geo-result' }, [output]);
	input.addEventListener('input', () => {
		ui.geoInput = input.value;
		input.setCustomValidity('');
		ui.geoResult = null;
		ui.setError('geo_lookup');
		panel.inert = true;
	});
	const lookup = (value, offset = 0, search = '') => {
		const entry = listEntry(value);
		if (!entry || entry.startsWith('full:') || entry.includes('/')) {
			input.setCustomValidity('Введи домен, IP-адрес или код категории.');
			input.reportValidity();
			return;
		}
		ui.geoInput = entry.replace(/^domain:/, '');
		ui.run('geo_lookup', { value: entry, offset, search }, '', { refresh: false })
			.then(() => revealGeo(ui.panel.querySelector('.dx-geo-result')));
	};
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			lookup(input.value);
		}
	});
	const categoryTag = value => actionButton([tagValue(value, true)], () => lookup(value), disabled,
		{ className: 'dx-list-tag dx-geo-tag' });
	const header = [
		E('div', { class: 'dx-row dx-search-tools' }, [
			input, ui.action('geo_lookup', 'Проверить', () => lookup(input.value), disabled, 'Проверяем…')
		]),
		E('div', { class: 'dx-note dx-help dx-geo-examples' }, [
			E('span', {}, 'Примеры'), categoryTag('geosite:anthropic'), categoryTag('geoip:telegram')
		]),
		E('p', { class: 'dx-note dx-help dx-geo-saved' }, 'Проверка учитывает только сохраненные изменения')
	];
	const rows = [];
	const selectList = value => {
		const lists = [...data.management.lists.map(list => ui.listDrafts.get(list.id) ?? list),
			...newLists(ui)].filter(list => !list.remove);
		const options = [['new', 'Новый список'], ...lists.map(list => [list.id || list.key, list.name || 'Без названия'])];
		const selected = options.some(([id]) => id === ui.geoList) ? ui.geoList : lists[0]?.id || lists[0]?.key || 'new';
		const fields = control('Добавить в список', options, selected, key => { ui.geoList = key; },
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
		const count = result.search ? 'Найдено ' + result.matched + ' из ' + result.total : entryCount(result.total, false);
		rows.push(row('Категория', count));
		if (result.total > 10 || result.search)
			rows.push(E('div', { class: 'dx-row dx-search-tools' }, [search, actionButton('Найти', applySearch, disabled)]));
		rows.push(result.entries.length ? E('div', { class: 'dx-list-entries' }, result.entries.map(entry =>
			E('span', { class: 'dx-list-tag dx-geo-tag' }, [E('span', { class: 'dx-list-tag-value' }, entry)]))) :
			emptyList(result.search ? 'Совпадений нет' : 'В категории нет записей'));
		if (result.matched > 50 || result.offset) {
			rows.push(E('div', { class: 'dx-row dx-geo-pages' }, [
				actionButton('Назад', () => lookup(result.category, result.offset - 50, result.search), disabled || !result.offset),
				E('span', { class: 'dx-value' }, (result.offset + 1) + '–' + (result.offset + result.entries.length) +
					' из ' + result.matched),
				actionButton('Далее', () => lookup(result.category, result.offset + 50, result.search),
					disabled || result.offset + result.entries.length >= result.matched)
			]));
		}
		rows.push(selectList(result.category));
	} else if (result?.route) {
		const route = result.route;
		const proxy = data.proxies?.find(item => item.id === route.target);
		const icon = route.kind === 'auto' ? E('img', { class: 'dx-geo-gauge', src: dxRouting.assets + '/gauge.svg', alt: '' }) :
			route.kind === 'node' && !proxy ? dxRouting.bridgeFlag(route) : null;
		const via = proxy ? 'Прокси · ' + proxy.name : route.kind === 'disabled' ? 'VPN выключен' :
			route.kind === 'unknown' ? 'Маршрут не определен' : routeLabel(route);
		rows.push(row('Маршрут', E('span', { class: 'dx-geo-via' }, [...(icon ? [icon] : []), via])));
		rows.push(...proxyOverrideWarning(data, route.target, ui));
		if (route.rule)
			rows.push(row(route.source === 'list' ? 'Список' : 'Правило', route.rule));
		if (route.conditional)
			rows.push(E('p', { class: 'dx-note dx-help' }, 'Маршрут может зависеть от IP после DNS, устройства, порта или протокола'));
		if (result.categories.length) {
			const content = E('div', { class: 'dx-list-content' }, [
				E('div', { class: 'dx-list-entries' }, result.categories.map(categoryTag))
			]);
			const { body, toggle } = disclosure('geo', content, !!ui.geoExpanded, open => {
				ui.geoExpanded = open;
				if (open)
					revealGeo(body);
			});
			toggle.setAttribute('aria-label', 'Категории');
			const head = row('Категории', String(result.categories.length));
			head.classList.add('dx-list-head');
			head.append(toggle);
			rows.push(head, body);
		}
		if (!route.rule)
			rows.push(selectList(listEntry(result.value)));
	}
	output.append(...rows);
	return [...header, panel];
}

function newLists(ui) {
	return [...ui.listDrafts.values()].filter(list => !list.id).reverse();
}

function listsSection(data, ui) {
	const lists = data.management.lists;
	const create = newLists(ui);
	const add = actionButton('Добавить', () => ui.addEntryToList('new', null),
		ui.busy || !L.hasViewPermission(), { className: 'dx-list-new' });
	const hint = checkDescription('Выбери сервер для группы доменов', 'Объедини домены в список и выбери для них общий сервер');
	const block = section('Мои списки', [listIntro(hint, add, lists.length || create.length)]);
	block.classList.add('dx-lists');
	block.append(E('div', { class: 'dx-list-editor' }, create.map(item => listCard(data, ui, item))),
		...lists.map(list => listCard(data, ui, list)));
	return block;
}

function bindLists(ui) {
	ui.listDrafts = new Map();
	ui.listView = new Map();
	ui.listWarnings = new Map();
	ui.geoInput = '';

	let sequence = 0;
	ui.addEntryToList = (key, value) => {
		const creating = key === 'new';
		if (creating)
			key = 'new-' + (++sequence);
		const source = ui.data.management.lists.find(item => item.id === key);
		const draft = ui.listDrafts.get(key) ?? {
			...(source ?? { id: '', key, name: '', strict: false, target: defaultTarget(ui.data) }),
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
		if (!source || (value && !duplicate && draft.entries.length > source.entries.length))
			ui.listDrafts.set(key, draft);
		ui.updateSitesBar();
		ui.listView.set(key, { input: '', ...ui.listView.get(key), search: '', open: true,
			feedback: duplicate ? 'Эта запись уже есть в списке' : '' });
		const slot = () => ui.panel.querySelector('.dx-list-editor');
		const resize = creating && heightMotion(slot());
		ui.draw();
		const editor = slot();
		if (resize && editor) {
			resize(editor);
			editor.firstElementChild?.classList.add('dx-tab-enter');
		}
		if (creating)
			document.getElementById('dx-list-name-' + key)?.focus({ preventScroll: true });
		const head = document.getElementById('dx-list-target-' + key);
		if (head && (value || head.getBoundingClientRect().bottom > window.innerHeight - 80))
			head.scrollIntoView({ block: 'nearest', behavior: motionAllowed.matches ? 'smooth' : 'instant' });
	};
	ui.discardSites = () => {
		ui.configDraft = null;
		ui.invalidPresets = null;
		for (const key of ui.listDrafts.keys()) {
			ui.setError('list:' + key);
			ui.listView.delete(key);
		}
		ui.listDrafts.clear();
	};
	ui.saveSites = async () => {
		const checked = ui.geoResult?.route && listEntry(ui.geoInput);
		const refreshRoute = () => checked && ui.run('geo_lookup', { value: checked, offset: 0, search: '' }, '', { refresh: false });
		if (!ui.listDrafts.size) {
			const reply = await ui.applyConfiguration(false);
			if (reply?.state === 'done')
				await refreshRoute();
			return;
		}
		const config = ui.configDraft;
		if (config && !ui.validConfiguration(config))
			return;
		const lists = [];
		for (const [key, draft] of ui.listDrafts) {
			const { id, target, strict, entries, revision } = draft;
			const name = draft.name.trim();
			if (!draft.remove && (!name || (entries.length && !target))) {
				ui.setError('rules', !name ? 'Укажи название списка' : 'Выбери сервер для списка «' + name + '»');
				ui.draw();
				const updated = document.getElementById('dx-list-' + key);
				if (!name)
					updated?.querySelector('.dx-sub-edit')?.click();
				updated?.querySelector('.dx-list-head')?.scrollIntoView({ block: 'center' });
				updated?.querySelector(!name ? '.dx-list-name input' : 'select')?.focus({ preventScroll: true });
				return;
			}
			lists.push({ id, name, target, strict, entries, revision, remove: !!draft.remove });
		}
		const payload = {
			profile: config?.profile ?? ui.data.shunt.id,
			revision: config?.revision ?? ui.data.shunt.shared.revision,
			presets: config?.presets, lists, lists_revision: ui.data.management.lists_revision,
			accept_restart: ui.data.enabled
		};
		if (payload.accept_restart && !await confirmRestart('Сохранить изменения на вкладке «Сайты»?'))
			return;
		const save = () => ui.run('sites_save', payload, 'Изменения сохранены', { key: 'rules' });
		let reply = await save();
		if (reply?.state === 'list_overlap') {
			const examples = reply.warnings.slice(0, 4).map(warning =>
				warning.value.replace(/^domain:/, '') + ' уже входит в правило «' + warning.name + '»');
			if (!await confirmDialog({
				title: 'Некоторые записи уже используются',
				text: examples.join('. ') + '. При совпадении сработает первое правило',
				confirm: 'Сохранить'
			}))
				return;
			payload.accept_overlap = true;
			reply = await save();
		}
		if (reply?.state === 'done') {
			for (const key of ui.listDrafts.keys())
				ui.listWarnings.delete(key);
			ui.discardSites();
			for (const result of reply.results ?? []) {
				ui.listView.set(result.id, { input: '', search: '', open: true });
				ui.listWarnings.set(result.id, { items: result.warnings, partial: result.warnings_partial });
			}
			ui.draw();
			await refreshRoute();
		}
	};
}

return baseclass.extend({ sites, bindLists });
