'use strict';
'require baseclass';
'require doxfie.api as dxApi';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';

const { section, control, settingRow, actionButton, buttonControl, editInput, segments, copyButton, copyText, emptyList } = dxComponents;
const { routeLabel } = dxRouting;
const searchFrom = 8, restoreFor = 600;

const plural = (n, one, few, many) => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? one :
	n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

const routeText = route => !route ? '' : route.rule ? route.rule + ' · ' + routeLabel(route) : routeLabel(route);
const isDirect = route => route?.kind === 'direct';
const isVpn = route => ['auto', 'node'].includes(route?.kind);

// The reader fills in the name of the application and sends it to any assistant.
const question = groups => [
	'Приложение: [впиши название]',
	'',
	'Оно не работает без VPN. Ниже домены, к которым обращалось устройство, пока приложение было открыто.',
	'Какие из них нужно открывать через VPN, чтобы приложение заработало? Не включай рекламу, аналитику и служебные домены самого устройства.',
	'Если нужны почти все поддомены, укажи только основной домен. Ответь списком, по одному домену в строке.',
	'',
	...groups.flatMap(group => [group.base, ...[...group.hosts.keys()].filter(host => host !== group.base).map(host => '- ' + host)])
].join('\n');

function bindCapture(ui) {
	const state = ui.capture = { phase: 'idle', id: '', device: '', groups: new Map(), count: 0, selected: new Set(),
		filter: 'all', search: '', list: '', elapsed: 0, full: false, error: '' };
	let card, timer, restored = false, request = 0;

	const clear = () => {
		Object.assign(state, { id: '', groups: new Map(), count: 0, selected: new Set(), filter: 'all', search: '', elapsed: 0, full: false, error: '' });
		search.value = '';
		rows.clear();
		list.replaceChildren();
	};
	const accept = reply => {
		if (reply.id !== state.id) {
			clear();
			state.id = reply.id;
		}
		state.device = reply.mac;
		state.elapsed = reply.elapsed;
		state.full = reply.full;
		// A late reply can repeat the hosts that are already here.
		for (const { host, base, route } of reply.hosts.slice(Math.max(0, state.count - reply.offset))) {
			const group = state.groups.get(base) ?? { base, hosts: new Map() };
			group.hosts.set(host, route);
			state.groups.set(base, group);
			state.count++;
		}
		if (reply.state === 'failed')
			state.error = 'Не удалось начать сбор. Попробуй еще раз';
		state.phase = reply.state === 'failed' ? 'idle' : reply.state === 'done' ? 'done' :
			state.phase === 'stopping' ? 'stopping' : reply.state;
	};
	const poll = async () => {
		const own = request;
		let reply;
		try {
			reply = await dxApi.manage('capture_read', { id: state.id, from: state.count });
		} catch {}
		if (own !== request || !ui.panel.isConnected)
			return;
		if (reply?.id)
			accept(reply);
		else if (reply)
			state.phase = state.count ? 'done' : 'idle';
		update();
		if (!['idle', 'done'].includes(state.phase))
			timer = window.setTimeout(poll, 1000);
	};
	const follow = () => {
		window.clearTimeout(timer);
		request++;
		return poll();
	};
	const start = async () => {
		clear();
		state.phase = 'starting';
		update();
		let reply;
		try {
			reply = await dxApi.manage('capture_start', { mac: state.device });
		} catch {}
		if (reply?.state === 'starting')
			return follow();
		state.phase = 'idle';
		state.error = reply?.state === 'invalid' ? 'Устройство не в сети. Обнови список во вкладке «Устройства»' :
			'Не удалось начать сбор. Попробуй еще раз';
		update();
	};
	const finish = async () => {
		state.phase = 'stopping';
		update();
		try {
			await dxApi.manage('capture_stop', {});
		} catch {
			state.phase = 'running';
			state.error = 'Не удалось остановить сбор. Попробуй еще раз';
		}
		follow();
	};
	// The router keeps collecting while the page is closed, for example when the application runs on the same phone.
	const restore = async () => {
		restored = true;
		const own = request;
		try {
			const reply = await dxApi.manage('capture_read', {});
			if (own !== request || state.phase !== 'idle' || !reply.id || reply.state === 'failed' ||
				(reply.state === 'done' && (reply.age > restoreFor || !reply.hosts.length)))
				return;
			accept(reply);
			update();
			if (state.phase !== 'done')
				timer = window.setTimeout(poll, 1000);
		} catch {}
	};

	const device = E('div', { class: 'dx-row dx-capture-device' });
	const status = E('div', { class: 'dx-row dx-capture-status' });
	const caption = E('span', {}), hint = E('span', { class: 'dx-help dx-description' }), time = E('span', { class: 'dx-value dx-capture-time' });
	const marker = E('span', { class: 'dx-dot dx-good dx-capture-dot', 'aria-hidden': 'true' });
	const toggle = E('span', { class: 'dx-capture-toggle' });
	status.append(marker, E('span', { class: 'dx-label', role: 'status' }, [caption, hint]), time, toggle);
	const note = E('p', { class: 'dx-note dx-help dx-capture-note' });
	const error = E('div', { class: 'dx-action-error', role: 'alert' });
	const filters = E('div', { class: 'dx-row dx-capture-filters' });
	const search = editInput('dx-capture-search', 'Поиск по доменам', '', { type: 'search', placeholder: 'Поиск' });
	const list = E('div', { class: 'dx-capture-list' });
	const empty = E('div');
	const copied = copyButton({ action: 'capture_copy', label: 'Скопировать домены с вопросом', text: 'Скопировать',
		success: 'Скопировано', feedbackMs: 2000, copy: async button => {
			const ok = await copyText(question([...state.groups.values()]), button.parentElement);
			ui.notify(ok ? 'Домены скопированы вместе с вопросом. Впиши название приложения и отправь ИИ' : 'Не удалось скопировать');
			return ok;
		} });
	const advice = settingRow('Не знаешь, что выбрать?',
		'Скопируй домены и отправь ИИ, например ChatGPT или Claude. Домены из ответа вставь в «Мои списки»', copied,
		{ className: 'dx-capture-advice' });
	const footer = E('div', { class: 'dx-row dx-capture-footer' });
	search.addEventListener('input', () => { state.search = search.value.trim().toLowerCase(); update(); });

	const check = (value, label = value) => {
		const box = E('input', { type: 'checkbox', class: 'dx-capture-check', id: 'dx-capture-' + value, 'aria-label': label });
		box.addEventListener('change', () => {
			box.checked ? state.selected.add(value) : state.selected.delete(value);
			// The base domain already covers its subdomains.
			if (box.checked)
				for (const host of state.groups.get(value)?.hosts.keys() ?? [])
					if (host !== value)
						state.selected.delete(host);
			update();
		});
		return box;
	};
	const rows = new Map();
	const groupRow = group => {
		const box = check(group.base);
		const about = E('span', { class: 'dx-help dx-description' }), count = E('span', { class: 'dx-help dx-list-count' });
		const hosts = E('div', { class: 'dx-list-content' }), known = new Map();
		const body = E('div', { class: 'dx-list-body', inert: '' }, [hosts]);
		let open = false;
		const expand = buttonControl([E('span', { class: 'dx-chevron' })], () => { open = !open; sync(); }, false, 'dx-list-toggle',
			{ 'aria-label': 'Поддомены ' + group.base });
		const head = E('label', { class: 'dx-row dx-list-head dx-capture-head' }, [box,
			E('span', { class: 'dx-label' }, [group.base, about]), count, expand]);
		const element = E('div', { class: 'dx-list-card' }, [head, body]);
		const sync = () => {
			const names = [...group.hosts.keys()].filter(host => host !== group.base);
			for (const host of names) {
				if (known.has(host))
					continue;
				const item = check(host), via = E('span', { class: 'dx-help dx-capture-via' }, routeText(group.hosts.get(host)));
				known.set(host, { item, via });
				hosts.append(E('label', { class: 'dx-row dx-capture-host' }, [item, E('span', { class: 'dx-label' }, host), via]));
			}
			const whole = state.selected.has(group.base);
			box.checked = whole;
			box.indeterminate = !whole && names.some(host => state.selected.has(host));
			const routes = new Set([...group.hosts.values()].map(routeText));
			for (const [host, { item, via }] of known) {
				via.hidden = routes.size < 2;
				item.checked = whole || state.selected.has(host);
				item.disabled = whole;
			}
			about.textContent = routes.size > 1 ? 'Разные маршруты' : [...routes][0];
			count.textContent = names.length ? plural(names.length, 'поддомен', 'поддомена', 'поддоменов') : '';
			expand.hidden = !names.length;
			expand.setAttribute('aria-expanded', String(open));
			body.inert = !open;
		};
		return { element, sync };
	};

	const updateStatus = () => {
		const running = state.phase === 'running', found = state.groups.size;
		marker.hidden = !running;
		time.hidden = !running;
		time.textContent = clock(state.elapsed);
		const text = { starting: 'Запускаем сбор…', stopping: 'Останавливаем сбор…', done: 'Сбор завершен' }[state.phase] ??
			'Открой приложение на этом устройстве';
		if (caption.textContent !== text)
			caption.textContent = text;
		const about = running ? 'Если оно уже открыто, закрой его полностью и запусти снова. Сделай то, что не работает: включи видео или войди в аккаунт' :
			state.phase !== 'done' ? '' : !found ? 'Доменов нет' : state.full ? 'Собраны первые 500 адресов' :
			'Найдено: ' + plural(found, 'домен', 'домена', 'доменов');
		if (hint.textContent !== about)
			hint.textContent = about;
		hint.hidden = !about;
	};
	const addSelected = () => {
		const values = [...state.selected].map(host => 'domain:' + host);
		const target = footer.querySelector('select').value;
		ui.addEntryToList(target, values[0]);
		const key = target === 'new' ? [...ui.listDrafts.keys()].at(-1) : target;
		for (const value of values.slice(1))
			ui.addEntryToList(key, value);
		state.selected.clear();
		ui.notify((values.length === 1 ? 'Домен добавлен' : 'Добавлено: ' + plural(values.length, 'домен', 'домена', 'доменов')) +
			'. Проверь список и нажми «Сохранить»');
		update();
	};
	const drawControls = () => {
		const active = ['starting', 'running', 'stopping'].includes(state.phase);
		const live = ui.data.management.devices.filter(item => item.ip);
		if (!live.some(item => item.mac === state.device))
			state.device = '';
		const name = item => item.alias || item.name;
		const fields = control('Устройство', live.map(item => [item.mac, name(item)]), state.device, value => {
			state.device = value;
			state.error = '';
			update();
		}, active, 'dx-capture-device', 'Выбери устройство');
		device.replaceChildren(...fields);
		const chosen = live.find(item => item.mac === state.device);
		note.textContent = !live.length ? 'Нет устройств в сети' : chosen?.target === '@direct' ?
			'Это устройство работает без VPN. Списки на него не действуют, пока во вкладке «Устройства» выбрано «Все напрямую»' : '';
		note.hidden = !note.textContent;
		const button = active ? actionButton('Остановить', finish, state.phase !== 'running') :
			actionButton(state.phase === 'done' ? 'Собрать снова' : 'Начать', start, !chosen || !L.hasViewPermission(),
				{ variant: state.phase === 'done' ? 'secondary' : 'primary' });
		button.id = 'dx-capture-run';
		const focused = toggle.contains(document.activeElement);
		toggle.replaceChildren(button);
		if (focused)
			button.focus({ preventScroll: true });
	};
	const drawFooter = () => {
		const lists = [...ui.data.management.lists.map(item => ui.listDrafts.get(item.id) ?? item),
			...[...ui.listDrafts.values()].filter(item => !item.id)].filter(item => !item.remove);
		const unnamed = lists.find(item => !item.id && !item.name.trim());
		const options = [...(unnamed ? [] : [['new', 'Новый список']]), ...lists.map(item => [item.id || item.key, item.name.trim() || 'Без названия'])];
		if (!options.some(([id]) => id === state.list))
			state.list = options[0][0];
		const [, select] = control('Список', options, state.list, value => { state.list = value; }, false, 'dx-capture-list');
		select.setAttribute('aria-label', 'Добавить в список');
		footer.replaceChildren(E('span', { class: 'dx-label' }, 'Выбрано ' + state.selected.size), select,
			actionButton('Добавить', addSelected, false, { icon: 'plus', variant: 'primary', className: 'dx-capture-add' }));
	};
	let controlsKey, footerKey, filtersKey;
	const update = () => {
		if (!card)
			return;
		const groups = [...state.groups.values()], idle = state.phase === 'idle';
		const key = JSON.stringify([state.phase, state.device, ui.data.management.devices]);
		if (key !== controlsKey) {
			controlsKey = key;
			drawControls();
		}
		intro.hidden = !idle;
		status.classList.toggle('dx-capture-idle', idle);
		caption.parentElement.hidden = idle;
		error.hidden = !state.error;
		error.textContent = state.error;
		updateStatus();
		for (const group of groups) {
			if (!rows.has(group.base))
				rows.set(group.base, groupRow(group));
			const { element, sync } = rows.get(group.base);
			if (!element.parentElement)
				list.append(element);
			sync();
			const routes = [...group.hosts.values()];
			element.hidden = (state.filter === 'direct' && !routes.some(isDirect)) || (state.filter === 'vpn' && !routes.some(isVpn)) ||
				(!!state.search && ![...group.hosts.keys(), group.base].some(host => host.includes(state.search)));
		}
		const count = match => groups.filter(group => [...group.hosts.values()].some(match)).length;
		const direct = count(isDirect), vpn = count(isVpn);
		filters.hidden = !groups.length;
		const filterKey = JSON.stringify([state.filter, groups.length, direct, vpn]);
		if (filterKey !== filtersKey) {
			filtersKey = filterKey;
			const focus = filters.contains(document.activeElement) && document.activeElement.dataset.dxAction;
			const buttons = segments('Маршрут', [['all', 'Все ' + groups.length], ['direct', 'Напрямую ' + direct], ['vpn', 'Через VPN ' + vpn]],
				state.filter, value => { state.filter = value; update(); }, { key: 'capture_', disabled: () => false });
			if (!filters.contains(search))
				filters.append(E('span'), search);
			filters.firstElementChild.replaceWith(buttons);
			if (focus)
				filters.querySelector(`[data-dx-action="${focus}"]`)?.focus({ preventScroll: true });
		}
		search.hidden = groups.length <= searchFrom && !state.search;
		const visible = groups.some(group => !rows.get(group.base).element.hidden);
		const message = idle || visible ? '' : groups.length ? 'Совпадений нет' : state.phase === 'done' ?
			'Устройство ни к чему не обращалось. Закрой приложение полностью и собери домены еще раз' :
			state.phase === 'running' ? 'Ждем домены…' : '';
		empty.replaceChildren(...(message ? [emptyList(message)] : []));
		advice.hidden = state.phase !== 'done' || !groups.length;
		footer.hidden = !state.selected.size;
		const lists = [...ui.data.management.lists, ...ui.listDrafts.values()].map(item => [item.id || item.key, item.name, !!item.remove]);
		const nextFooter = JSON.stringify([[...state.selected], lists]);
		if (nextFooter !== footerKey) {
			footerKey = nextFooter;
			drawFooter();
		}
	};
	const intro = E('p', { class: 'dx-note dx-help dx-capture-intro' },
		'Покажет, к каким сайтам обращается приложение на телевизоре или телефоне. Нужные домены можно сразу добавить в список');
	ui.captureSection = () => {
		if (!card) {
			card = section('Сбор доменов', [intro, device, note, status, error, filters, list, empty, advice, footer]);
			card.classList.add('dx-capture');
			card.id = 'dx-capture';
		}
		update();
		if (!restored && L.hasViewPermission())
			restore();
		return card;
	};
	ui.captureDevice = mac => {
		if (['idle', 'done'].includes(state.phase)) {
			request++;
			restored = true;
			clear();
			state.device = mac;
			state.phase = 'idle';
		}
		window.location.hash = '#sites';
		setTimeout(() => {
			card?.scrollIntoView({ block: 'start' });
			document.getElementById('dx-capture-run')?.focus({ preventScroll: true });
		}, 250);
	};
}

return baseclass.extend({ bindCapture });
