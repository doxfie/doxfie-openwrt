'use strict';
'require baseclass';
'require doxfie.api as dxApi';
'require dom';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.presets as dxPresets';

const {
	row, section, emptyList, disclosure, listIntro, checkDescription, heightMotion, motionAllowed, buttonControl, actionButton, editableName, editInput, control, confirmDeleteList,
	confirmDialog, confirmRestart
} = dxComponents;
const { routeLabel, modeLabel, sitesAndServicesLabel, siteChoices, defaultTarget } = dxRouting;
const { presetIntro, presetRows, addressOverrideWarning } = dxPresets;

function sites(data, ui) {
	const shunt = data.shunt;
	if (!shunt?.shared || !data.management)
		return [section('Маршрутизация', [row('Маршрут для сайтов', shunt ? routeLabel(shunt.fallback) : modeLabel(data))])];

	const intro = presetIntro(false, shunt);
	return [
		section(sitesAndServicesLabel, [
			...(intro ? [intro] : []),
			...presetRows(data, ui, false)
		]),
		listsSection(data, ui),
		ui.captureSection(),
		section('Проверка правил и категорий', geoCheck(data, ui))
	];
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

const listLimit = 500;
const compactLists = window.matchMedia('(max-width: 540px)');
const desktopPageSize = 30;
const listPageSize = () => compactLists.matches ? 10 : desktopPageSize;
const pageStart = (index, size) => Math.floor(Math.max(0, index) / size) * size;

function entryPager(search, onPage, disabled) {
	let offset, size, focused;
	const arrow = (label, step) => buttonControl('', () => onPage(offset + step * size), disabled,
		'dx-button dx-button-secondary dx-button-icon dx-page-arrow', { 'aria-label': label, title: label });
	const previous = arrow('Предыдущая страница', -1);
	const next = arrow('Следующая страница', 1);
	const range = E('span', { class: 'dx-value', role: 'status' });
	const row = E('div', { class: 'dx-entry-pages', hidden: '' }, [range, previous, next]);
	return {
		toolbar: E('div', { class: 'dx-row dx-list-search' }, [search, row]),
		pending() {
			if (row.contains(document.activeElement))
				focused = document.activeElement;
			previous.disabled = next.disabled = true;
		},
		update(start, length, total, pageSize) {
			offset = start;
			size = pageSize;
			row.hidden = total <= size && !offset;
			range.textContent = row.hidden ? '' : (offset + 1) + '–' + (offset + length) + ' из ' + total;
			const active = focused || (row.contains(document.activeElement) && document.activeElement);
			previous.disabled = disabled || !offset;
			next.disabled = disabled || offset + length >= total;
			if (active && !row.hidden && (document.activeElement === document.body || document.activeElement === active))
				(active.disabled ? row.querySelector('button:enabled') : active)?.focus({ preventScroll: true });
			focused = null;
		}
	};
}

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
		return E('div', { class: 'dx-list-card' }, [
			E('div', { class: 'dx-row' }, [E('span', { class: 'dx-label' }, 'Будет удален список «' + list.name + '»'), undo])
		]);
	}
	const choices = siteChoices(data, !current.strict && !!data.shunt?.shared?.auto_available, current.target);
	if (current.target && !choices.some(([id]) => id === current.target))
		choices.push([current.target, 'Сервер недоступен']);
	const count = E('span', { class: 'dx-help dx-list-count' });
	const card = E('div', { class: 'dx-list-card', id: 'dx-list-' + key });
	const addressNote = E('div', { class: 'dx-list-address-note' });
	const syncAddressNote = () => {
		const note = addressOverrideWarning(data, current.entries, ui);
		if (!!note.length !== addressNote.hasChildNodes())
			dom.content(addressNote, note);
	};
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
		syncAddressNote();
		ui.updateSitesBar();
	};
	const input = editInput('dx-list-input-' + key, 'Записи списка', view.input, {
		placeholder: compactLists.matches ? 'example.com' : 'example.com, geosite:youtube, 192.0.2.0/24',
		autocapitalize: 'none', autocorrect: 'off'
	});
	input.disabled = disabled;
	const feedback = E('p', { class: 'dx-note dx-help dx-list-feedback', role: 'status' }, view.feedback || '');
	input.addEventListener('input', () => {
		view.input = input.value;
		ui.updateSitesBar();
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
	const add = (saving = false) => {
		// Preserve commas inside a URL path or query while accepting comma-separated hosts.
		const values = view.input.trim().split(/\s+|,(?=https?:\/\/)/i).flatMap(token =>
			/^https?:\/\/[^/?#,]+[/?#]/i.test(token) ? [token] : token.split(',')).filter(Boolean);
		const parsed = values.map(listEntry);
		const unique = new Set([...current.entries, ...parsed]);
		if (!parsed.length || parsed.includes(null) || unique.size > listLimit) {
			input.setCustomValidity(unique.size > listLimit ? 'В списке может быть до 500 записей' :
				'Проверь запись. Подойдут example.com, 192.0.2.0/24, geosite:youtube или geoip:telegram');
			input.focus();
			input.reportValidity();
			return false;
		}
		const duplicates = current.entries.length + parsed.length - unique.size;
		view.feedback = !duplicates ? '' : parsed.length === 1 ? 'Эта запись уже есть в списке' :
			'Пропущено повторов: ' + duplicates;
		if (unique.size === current.entries.length) {
			feedback.textContent = view.feedback;
			if (saving)
				view.input = input.value = '';
			else {
				input.focus({ preventScroll: true });
				input.select();
			}
			return true;
		}
		view.input = input.value = '';
		view.search = search.value = '';
		view.offset = pageStart(unique.size - 1, listPageSize());
		updateEntries([...unique]);
		if (!saving)
			input.focus({ preventScroll: true });
		return true;
	};
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			add();
		}
	});
	const search = editInput('dx-list-search-' + key, 'Поиск по списку', view.search, {
		type: 'search', placeholder: 'Поиск'
	});
	const entries = E('div', { class: 'dx-list-entries' });
	const pager = entryPager(search, offset => {
		const resize = heightMotion(card);
		view.offset = offset;
		drawEntries();
		resize?.(card);
	}, ui.busy);
	const results = E('div', { class: 'dx-list-results' }, [pager.toolbar, entries]);
	const addButton = actionButton('Добавить', () => add(), disabled, { icon: 'plus' });
	addButton.addEventListener('mousedown', event => {
		if (event.button === 0 && document.activeElement === input)
			event.preventDefault();
	});
	// Keep the input mounted and focused while editing the draft.
	const updateEntries = values => {
		const resize = heightMotion(card);
		edit(next => { next.entries = values; });
		feedback.textContent = view.feedback;
		drawEntries();
		resize?.(card);
	};
	const updateCount = found => {
		const total = current.entries.length;
		count.textContent = found == null ? entryCount(total) :
			(compactLists.matches ? '' : 'Найдено ') + found + ' из ' + total;
	};
	let matches;
	const drawEntries = () => {
		const size = listPageSize();
		pager.toolbar.hidden = current.entries.length <= Math.min(10, size) && !view.search;
		const query = view.search.trim().toLowerCase();
		// Keep the search field in place when filtering near the bottom of the document.
		if (!query)
			results.style.minHeight = '';
		else if (results.isConnected)
			results.style.minHeight = results.getBoundingClientRect().height + 'px';
		const filtered = current.entries.filter(entry => entry.toLowerCase().includes(query));
		matches = query ? filtered.length : null;
		updateCount(matches);
		view.offset = pageStart(Math.min(view.offset || 0, filtered.length - 1), size);
		const page = filtered.slice(view.offset, view.offset + size);
		dom.content(entries, page.length ? page.map((entry, index) => listTag(entry, () => {
			view.feedback = '';
			updateEntries(current.entries.filter(value => value !== entry));
			const remaining = entries.querySelectorAll('button');
			(remaining[index] || remaining[index - 1] || input).focus({ preventScroll: true });
		}, disabled)) : [emptyList(query ? 'Совпадений нет' : 'В списке пока нет записей', { inline: true })]);
		pager.update(view.offset, page.length, filtered.length, size);
	};
	search.addEventListener('input', () => {
		view.search = search.value;
		view.offset = 0;
		drawEntries();
	});
	if (view.open)
		drawEntries();
	const { field: target, select: targetSelect } = dxComponents.routeControl(choices, current.target,
		value => {
			const resize = heightMotion(card);
			edit(next => { next.target = value; });
			ui.draw();
			const updated = document.getElementById(card.id);
			if (updated && updated !== card)
				resize?.(updated);
		}, disabled, 'dx-list-target-' + key, 'Выбрать сервер');
	const remove = actionButton(list.id ? 'Удалить список' : 'Отменить создание', async () => {
		const name = current.name.trim();
		let resize;
		if (list.id) {
			if (!await confirmDeleteList('«' + name + '» будет удален при сохранении изменений'))
				return;
			ui.listDrafts.set(key, { ...list, revision: current.revision ?? data.management.lists_revision,
				remove: true, previous: ui.listDrafts.get(key) });
		} else {
			if ((name || current.entries.length || view.input.trim()) && !await dxComponents.confirmDialog({
				title: 'Отменить создание списка?', text: 'Черновик и его записи будут потеряны',
				cancel: 'Вернуться', confirm: 'Отменить создание', danger: true
			}))
				return;
			resize = heightMotion(card.parentElement);
			ui.listDrafts.delete(key);
			ui.listView.delete(key);
			ui.listWarnings.delete(key);
			ui.setError(action);
			if (ui.geoList === key)
				ui.geoList = null;
		}
		ui.updateSitesBar();
		ui.draw();
		resize?.(ui.panel.querySelector('.dx-list-editor'));
	}, disabled, { variant: list.id ? 'danger' : 'secondary', className: 'dx-list-delete', icon: list.id && 'trash-2' });
	const tools = E('div', { class: 'dx-row dx-list-tools dx-list-actions' }, [remove]);
	const content = E('div', { class: 'dx-list-content' }, [
		results,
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
	view.addPending = () => {
		if (!card.isConnected || disabled)
			return false;
		if (!view.open)
			toggle.click();
		return add(true);
	};
	const field = editableName({
		id: 'dx-list-name-' + key, label: 'Название списка', action: 'Редактировать название списка',
		read: () => (ui.listDrafts.get(key) ?? list).name, fallback: 'Новый список', disabled,
		fieldClass: 'dx-list-name', textClass: 'dx-list-name-text', onClick: () => toggle.click(),
		initial: !list.id && !current.name.trim(),
		onDisplay: name => {
			const context = ' «' + name + '»';
			input.setAttribute('aria-label', 'Записи списка' + context);
			search.setAttribute('aria-label', 'Поиск по списку' + context);
			targetSelect.setAttribute('aria-label', 'Сервер для списка' + context);
			toggle.setAttribute('aria-label', 'Записи списка' + context);
		},
		change: name => {
			edit(next => { next.name = name; });
			const add = ui.panel.querySelector('.dx-list-new');
			const geo = ui.panel.querySelector('#dx-geo-list');
			if (add)
				add.disabled = disabled || !!unnamedList(ui);
			if (geo) {
				const option = Array.from(geo.options).find(item => item.value === key);
				if (option)
					option.textContent = name.trim() || 'Без названия';
				syncNewOption(geo, ui);
			}
		}
	});
	const caption = E('div', { class: 'dx-list-caption' }, [field]);
	const syncOpen = () => {
		if (view.open)
			tools.prepend(count);
		else
			caption.append(count);
		updateCount(view.open ? matches : null);
	};
	card.append(E('div', { class: 'dx-row dx-list-head' }, [
		caption, target, toggle
	]), addressNote, body, ...ui.errors(action));
	syncAddressNote();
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
	if (extra > 0 && area.top < window.innerHeight)
		window.scrollBy({ top: extra, behavior: motionAllowed.matches ? 'smooth' : 'instant' });
}

function geoCheck(data, ui) {
	const disabled = ui.busy || !L.hasViewPermission();
	const input = editInput('dx-geo-input', 'Домен, IP или код категории', ui.geoInput, {
		placeholder: window.matchMedia('(max-width: 440px)').matches ? 'Домен или IP' : 'Домен, IP, geosite: или geoip:',
		autocapitalize: 'none', autocorrect: 'off'
	});
	input.disabled = disabled;
	const output = E('div', { class: 'dx-list-content', 'aria-live': 'polite' });
	const panel = E('div', { class: 'dx-list-body dx-geo-result' }, [output]);
	const hideResult = () => {
		if (!panel.inert && output.childElementCount)
			dxComponents.suspendAnchoring(panel);
		panel.inert = true;
	};
	input.addEventListener('input', () => {
		ui.geoInput = input.value;
		input.setCustomValidity('');
		ui.cancelGeo();
		check.setPending(false);
		ui.geoResult = null;
		hideResult();
	});
	const lookup = value => {
		if (disabled || (ui.geoJob?.kind === 'check' && value === ui.geoInput))
			return;
		const entry = listEntry(value);
		if (!entry || entry.startsWith('full:') || entry.includes('/')) {
			input.setCustomValidity('Введи домен, IP-адрес или код категории');
			input.reportValidity();
			return;
		}
		if (value !== ui.geoInput) {
			ui.geoResult = null;
			hideResult();
		}
		input.setCustomValidity('');
		input.value = ui.geoInput = entry.replace(/^domain:/, '');
		ui.requestGeo(entry);
	};
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			lookup(input.value);
		}
	});
	const categoryTag = value => actionButton([tagValue(value, true)], () => lookup(value), disabled,
		{ className: 'dx-list-tag dx-geo-tag' });
	const check = ui.action('geo_lookup', 'Проверить', () => lookup(input.value), disabled, 'Проверяем…');
	const header = [
		E('div', { class: 'dx-row dx-search-tools' }, [input, check]),
		E('div', { class: 'dx-note dx-help dx-geo-examples' }, [
			E('span', {}, 'Примеры'), categoryTag('geosite:anthropic'), categoryTag('geoip:telegram')
		]),
		E('p', { class: 'dx-note dx-help dx-geo-saved' }, 'Проверка учитывает только сохраненные изменения')
	];
	const view = ui.geoView = { panel, check, hideResult };
	const render = () => {
		view.updatePage = null;
		const error = ui.errorMessage('geo_lookup');
		output.replaceChildren(...(error ? [E('div', { class: 'dx-action-error dx-help', role: 'alert' }, error)] :
			geoRows(data, ui, view, categoryTag, disabled)));
	};
	view.update = (kind, error) => {
		check.setPending(ui.geoJob?.kind === 'check');
		if ((kind === 'page' || kind === 'search') && view.updatePage) {
			view.updatePage(error);
			return;
		}
		if (ui.geoJob)
			return;
		const resize = heightMotion(panel);
		panel.inert = false;
		render();
		resize?.(panel);
		for (const child of output.children)
			child.classList.add('dx-geo-fade');
		if (kind === 'check')
			revealGeo(panel);
	};
	render();
	if (ui.geoJob)
		view.update(ui.geoJob.kind);
	return [...header, panel];
}

function geoRows(data, ui, view, categoryTag, disabled) {
	const result = ui.geoResult;
	const rows = [];
	const selectList = value => {
		const lists = [...data.management.lists.map(list => ui.listDrafts.get(list.id) ?? list),
			...newLists(ui)].filter(list => !list.remove);
		const options = [['new', 'Новый список'], ...lists.map(list => [list.id || list.key, list.name.trim() || 'Без названия'])];
		const selected = options.some(([id]) => id === ui.geoList) ? ui.geoList : lists[0]?.id || lists[0]?.key || 'new';
		const fields = control('Добавить в список', options, selected, key => { ui.geoList = key; },
			disabled, 'dx-geo-list');
		syncNewOption(fields[1], ui);
		return E('div', { class: 'dx-row dx-list-tools' }, [...fields, actionButton('Добавить', () => {
			ui.addEntryToList(fields[1].value, value);
		}, disabled, { icon: 'plus' })]);
	};
	if (result?.category) {
		const count = E('span', { role: 'status' });
		const search = editInput('dx-geo-search', 'Поиск по записям', ui.geoJob?.search ?? result.search, {
			type: 'search', placeholder: 'Поиск по записям', maxlength: 160
		});
		search.disabled = disabled;
		const matches = E('div', { class: 'dx-list-content' });
		const pager = entryPager(search, offset => {
			const page = ui.geoResult;
			// A category response holds up to 50 entries. Keep requests aligned
			// to desktop pages so all three mobile pages also fit after rotation.
			if (pageStart(offset, desktopPageSize) === page.offset) {
				ui.geoOffset = offset;
				renderPage(page);
			} else {
				ui.requestGeo(page.category, 'page', offset, page.search);
			}
		}, disabled);
		const renderPage = page => {
			const resize = matches.isConnected && heightMotion(matches);
			count.textContent = page.search ? 'Найдено ' + page.matched + ' из ' + page.total : entryCount(page.total, false);
			const size = listPageSize();
			const offset = pageStart(ui.geoOffset, size);
			const start = offset - page.offset;
			const entries = page.entries.slice(start, start + size);
			matches.replaceChildren(entries.length ? E('div', { class: 'dx-list-entries' }, entries.map(entry =>
				E('span', { class: 'dx-list-tag dx-geo-tag' }, [E('span', { class: 'dx-list-tag-value' }, entry)]))) :
				emptyList(page.search ? 'Совпадений нет' : 'В категории нет записей'));
			pager.update(offset, entries.length, page.matched, size);
			if (resize) {
				resize(matches);
				matches.firstElementChild.classList.add('dx-geo-fade');
			}
		};
		view.updatePage = error => {
			if (ui.geoJob) {
				pager.pending();
				if (ui.geoJob.kind === 'search')
					count.textContent = 'Ищем…';
				return;
			}
			renderPage(ui.geoResult);
			if (error)
				count.textContent = error;
		};
		const schedule = delay => {
			const query = search.value.trim().toLowerCase();
			if (query === ui.geoResult.search) {
				ui.cancelGeo();
				view.updatePage();
				return;
			}
			ui.requestGeo(result.category, 'search', 0, query, delay);
		};
		search.addEventListener('input', () => schedule(300));
		search.addEventListener('keydown', event => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				schedule(0);
			}
		});
		rows.push(row('Категория', count));
		if (result.total > listPageSize() || result.search)
			rows.push(pager.toolbar);
		renderPage(result);
		rows.push(matches);
		rows.push(selectList(result.category));
	} else if (result?.route) {
		const route = result.route;
		const proxy = data.proxies?.find(item => item.id === route.target);
		const icon = route.kind === 'auto' ? E('img', { class: 'dx-geo-route-icon', src: dxRouting.autoRouteIcon, alt: '' }) :
			route.kind === 'node' && !proxy ? dxRouting.bridgeFlag(route) : null;
		const via = proxy ? 'Прокси · ' + proxy.name : route.kind === 'disabled' ? 'VPN выключен' :
			route.kind === 'unknown' ? 'Маршрут не определен' : routeLabel(route);
		rows.push(row('Маршрут', E('span', { class: 'dx-geo-via' }, [...(icon ? [icon] : []), via])));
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
	return rows;
}

function newLists(ui) {
	return [...ui.listDrafts.values()].filter(list => !list.id).reverse();
}

function unnamedList(ui) {
	return newLists(ui).find(list => !list.name.trim());
}

function syncNewOption(select, ui) {
	const pending = unnamedList(ui);
	select.options[0].disabled = !!pending;
	if (pending && select.value === 'new')
		select.value = ui.geoList = pending.key;
}

function listsSection(data, ui) {
	const lists = data.management.lists;
	const create = newLists(ui);
	const add = actionButton('Добавить', () => ui.addEntryToList('new', null),
		ui.busy || !L.hasViewPermission() || !!unnamedList(ui), { className: 'dx-list-new', icon: 'plus' });
	const hint = checkDescription('Выбери сервер для группы доменов', 'Объедини домены в список и выбери для них общий сервер');
	const block = section('Мои списки', [
		listIntro(hint, add, lists.length || create.length),
		E('div', { class: 'dx-list-editor' }, create.map(item => listCard(data, ui, item))),
		...lists.map(list => listCard(data, ui, list))
	]);
	block.classList.add('dx-lists');
	return block;
}

// Review the fresh snapshot without committing. Never overwrite untouched presets.
async function reviewSites(ui, snapshot) {
	if (!snapshot.management || snapshot.management.setup || !snapshot.shunt?.shared ||
		snapshot.shunt.id !== ui.data.shunt?.id)
		return false;
	const lines = [];
	const describe = (item, protection) => {
		if (!item)
			return 'Отсутствует';
		if (item.remove)
			return 'Удаление';
		if (item.enabled === false)
			return 'Выключено';
		const target = siteChoices(snapshot, true, item.target).find(([id]) => id === item.target)?.[1] || 'Недоступен';
		const status = protection ? (item.strict ? ', защита включена' : ', защита выключена') : '';
		return [target + status, ...(item.entries || []).map(entry => entry.replace(/^domain:/, ''))].join('\n');
	};
	const compare = (name, current, draft) => {
		const protection = current?.strict || draft.strict;
		lines.push(E('section', {}, [
			E('h3', {}, name),
			E('dl', {}, [
				E('dt', {}, 'На роутере'), E('dd', {}, describe(current, protection)),
				E('dt', {}, 'Черновик'), E('dd', {}, describe(draft, protection))
			])
		]));
	};
	const config = ui.configuration(false, snapshot);
	for (const draft of ui.configDraft?.presets ?? []) {
		const original = ui.presetBaseline?.presets.find(item => item.id === draft.id);
		if (original && original.enabled === draft.enabled && original.strict === draft.strict && original.target === draft.target)
			continue;
		const preset = snapshot.management.presets.find(item => item.id === draft.id);
		if (!preset?.owned)
			return false;
		const current = config.presets.find(item => item.id === draft.id);
		compare(preset.name, current, draft);
		Object.assign(current, { enabled: draft.enabled, strict: draft.strict, target: draft.target });
	}
	for (const draft of ui.listDrafts.values()) {
		const current = snapshot.management.lists.find(item => item.id === draft.id);
		compare(current && current.name !== draft.name ? current.name + ' → ' + draft.name : draft.name, current, draft);
	}
	if (!await confirmDialog({
		title: 'Настройки изменились',
		text: 'Перенести твои изменения в новые настройки? После сверки нажми «Сохранить» на вкладке «Правила»',
		content: E('div', { class: 'dx-review', tabindex: '-1', role: 'region', 'aria-label': 'Сравнение изменений' }, lines),
		confirm: 'Перенести', cancel: 'Вернуться'
	}))
		return false;
	if (ui.configDraft) {
		ui.presetBaseline = ui.configuration(false, snapshot);
		ui.configDraft = config;
	}
	for (const [key, draft] of ui.listDrafts) {
		if (draft.id && !snapshot.management.lists.some(item => item.id === draft.id)) {
			if (draft.remove) {
				ui.listDrafts.delete(key);
				continue;
			}
			draft.key = key;
			draft.id = '';
		}
		draft.revision = snapshot.management.lists_revision;
		if (draft.previous)
			draft.previous.revision = draft.revision;
	}
	return true;
}

function bindLists(ui) {
	ui.reviewSites = snapshot => reviewSites(ui, snapshot);
	ui.listDrafts = new Map();
	ui.listView = new Map();
	ui.listWarnings = new Map();
	ui.geoInput = '';
	ui.geoOffset = 0;
	function resizeLists() {
		if (!ui.panel.isConnected)
			compactLists.removeEventListener('change', resizeLists);
		else if (ui.activeTab === 'sites')
			ui.draw();
	}
	compactLists.addEventListener('change', resizeLists);
	let geoTimer;
	ui.cancelGeo = () => {
		clearTimeout(geoTimer);
		ui.setError('geo_lookup');
		ui.geoJob = null;
	};
	ui.requestGeo = (value, kind = 'check', offset = 0, search = '', delay = 0) => {
		if (ui.busy || !L.hasViewPermission())
			return;
		ui.cancelGeo();
		const job = ui.geoJob = { kind, search };
		ui.geoView?.update(kind);
		const run = async () => {
			// A single router worker handles reads and saves. Discard superseded requests.
			if (ui.geoSearchTask)
				await ui.geoSearchTask;
			if (job !== ui.geoJob)
				return;
			ui.geoSearchTask = dxApi.send('geo_lookup', { value, offset: pageStart(offset, desktopPageSize), search });
			const reply = await ui.geoSearchTask;
			ui.geoSearchTask = null;
			if (job !== ui.geoJob)
				return;
			ui.geoJob = null;
			const fullCheck = kind === 'check' || kind === 'refresh';
			const error = reply.geo && (fullCheck || reply.geo.category === value) ? null :
				dxApi.operationMessages[reply.state] || 'Не удалось выполнить проверку';
			if (fullCheck) {
				ui.geoExpanded = false;
				if (error) {
					ui.setError('geo_lookup', error);
					geoTimer = setTimeout(() => {
						ui.setError('geo_lookup');
						if (ui.geoView?.panel.isConnected)
							ui.geoView.hideResult();
					}, 6000);
				}
			}
			if (!error || fullCheck) {
				ui.geoOffset = offset;
				ui.geoResult = reply.geo ?? null;
			}
			if (ui.geoView?.panel.isConnected)
				ui.geoView.update(kind, error);
		};
		if (delay)
			geoTimer = setTimeout(run, delay);
		else
			return run();
	};

	// The user confirms every match once, in the list or while saving.
	const accepted = new Set();
	const matchKey = warning => warning.value + ' ' + warning.name;
	ui.confirmOverlap = async (warnings, confirm) => {
		if (warnings.every(warning => accepted.has(matchKey(warning))))
			return true;
		const examples = warnings.slice(0, 4).map(warning =>
			warning.value.replace(/^(domain|full):/, '') + ' уже входит в правило «' + warning.name + '»');
		const agreed = await confirmDialog({
			title: 'Некоторые записи уже используются',
			text: examples.join('. ') + '. При совпадении сработает первое правило',
			confirm
		});
		if (agreed)
			warnings.forEach(warning => accepted.add(matchKey(warning)));
		return agreed;
	};
	// Saving checks the lists again, so a failed check does not stop the user here.
	ui.checkEntries = async (key, values) => {
		if (ui.geoSearchTask)
			await ui.geoSearchTask;
		const id = ui.data.management.lists.some(item => item.id === key) ? key : '';
		const reply = await dxApi.send('list_check', { id, profile: ui.data.shunt.id, entries: values });
		return reply.state === 'done' ? reply.warnings : [];
	};
	let sequence = 0;
	ui.addEntryToList = (key, value) => {
		if (key === 'new' && unnamedList(ui))
			return;
		const creating = key === 'new';
		if (creating)
			key = 'new-' + (++sequence);
		const source = ui.data.management.lists.find(item => item.id === key);
		const draft = ui.listDrafts.get(key) ?? {
			...(source ?? { id: '', key, name: '', strict: false, target: defaultTarget(ui.data) }),
			entries: [...(source?.entries ?? [])], revision: ui.data.management.lists_revision
		};
		const duplicate = value && draft.entries.includes(value);
		let offset = ui.listView.get(key)?.offset || 0;
		if (value && !duplicate) {
			if (draft.entries.length >= listLimit) {
				ui.setError('list:' + key, 'В списке уже 500 записей');
			} else {
				draft.entries.push(value);
				offset = pageStart(draft.entries.length - 1, listPageSize());
			}
		}
		if (!source || (value && !duplicate && draft.entries.length > source.entries.length))
			ui.listDrafts.set(key, draft);
		ui.updateSitesBar();
		ui.listView.set(key, { input: '', ...ui.listView.get(key), search: '', open: true, offset,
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
	ui.pendingEntries = () => [...ui.listView].filter(([key, view]) =>
		view.input.trim() && !ui.listDrafts.get(key)?.remove);
	ui.discardSites = () => {
		for (const [, view] of ui.pendingEntries())
			view.input = '';
		ui.configDraft = null;
		ui.invalidPresets = null;
		for (const key of ui.listDrafts.keys()) {
			ui.setError('list:' + key);
			ui.listView.delete(key);
		}
		ui.listDrafts.clear();
		accepted.clear();
	};
	ui.saveSites = async () => {
		// A collapsed editor can still contain text that has not passed validation.
		const pending = ui.pendingEntries();
		if (pending.length) {
			if (!await confirmDialog({
				title: 'Добавить введенные записи?',
				text: 'В списках остались записи, которые еще не добавлены. Проверь их перед сохранением',
				confirm: 'Добавить', cancel: 'Вернуться'
			}))
				return;
			for (const [, view] of pending) {
				if (ui.busy || !view.addPending?.())
					return;
			}
			ui.updateSitesBar();
			if (!ui.listDrafts.size && !ui.configDraft)
				return;
		}
		const checked = (ui.geoResult?.route || ui.geoJob?.kind === 'check') && listEntry(ui.geoInput);
		const refreshRoute = () => checked && ui.requestGeo(checked, 'refresh');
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
		if (payload.accept_restart && !await confirmRestart('Сохранить изменения на вкладке «Правила»?'))
			return;
		const save = () => ui.run('sites_save', payload, 'Изменения сохранены', { key: 'rules' });
		let reply = await save();
		while (reply?.state === 'list_overlap' || reply?.state === 'list_restart_confirmation') {
			if (reply.state === 'list_restart_confirmation') {
				if (payload.accept_restart || !ui.data.enabled ||
					ui.data.management.lists_revision !== payload.lists_revision ||
					ui.data.shunt?.shared?.revision !== payload.revision) {
					ui.setError('rules', 'Состояние VPN изменилось. Проверь настройки перед сохранением');
					ui.draw();
					return;
				}
				if (!await confirmRestart('VPN включен. Сохранить изменения?'))
					return;
				payload.accept_restart = true;
				reply = await save();
				continue;
			}
			if (payload.accept_overlap) {
				ui.setError('rules', 'Проверь пересечения записей и повтори сохранение');
				ui.draw();
				return;
			}
			if (!await ui.confirmOverlap(reply.warnings, 'Сохранить'))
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
