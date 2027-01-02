'use strict';
'require baseclass';

// All native buttons share creation and event wiring. Controls such as switches
// supply their own geometry, while action variants differ only in color.
function buttonControl(title, callback, disabled, className, attributes = {}) {
	const button = E('button', { type: 'button', class: className, ...attributes }, title);
	if (disabled)
		button.disabled = true;
	if (callback)
		button.addEventListener('click', callback);
	return button;
}

function buttonIcon(name) {
	return E('span', { class: 'dx-button-icon ' + name, 'aria-hidden': 'true' });
}

function actionButton(title, callback, disabled, { variant = 'secondary', className = '', icon } = {}) {
	const content = icon ? [buttonIcon('dx-icon-' + icon), ...(Array.isArray(title) ? title : [E('span', {}, title)])] : title;
	return buttonControl(content, callback, disabled,
		('dx-button dx-button-' + variant + (icon ? ' dx-button-labeled ' : ' ') + className).trim());
}

// A redraw replaces the button, so its look is captured before the label changes.
// Another redraw during the change continues it on the next button.
function labelMotion(previous, from) {
	const timing = motionTiming(previous);
	if (!timing)
		return null;
	const iconOffset = button => {
		const icon = button.querySelector('.dx-button-icon');
		return icon ? icon.getBoundingClientRect().left - button.getBoundingClientRect().left : 0;
	};
	const { opacity } = getComputedStyle(previous);
	const offset = iconOffset(previous);
	const started = performance.now();
	return {
		from,
		get active() { return performance.now() - started < timing.duration; },
		// The new button is mounted at the end of the current redraw.
		play: button => queueMicrotask(() => {
			if (!button.isConnected)
				return;
			button.labelAnimations?.forEach(animation => animation.cancel());
			button.labelAnimations = [button.animate([{ opacity }, { opacity: getComputedStyle(button).opacity }], timing)];
			// The icon and the label are centered together: slide them once the old label has faded.
			const delay = parseFloat(getComputedStyle(button).getPropertyValue('--status-fade-out')) || 0;
			const slide = { ...timing, delay, duration: timing.duration - delay, fill: 'backwards' };
			const shift = offset - iconOffset(button);
			if (shift)
				for (const part of button.querySelectorAll(':scope > span:not(.dx-action-width)'))
					button.labelAnimations.push(part.animate(
						[{ transform: `translateX(${shift}px)` }, { transform: 'none' }], slide));
			const elapsed = performance.now() - started;
			for (const animation of button.getAnimations({ subtree: true }))
				animation.currentTime = elapsed;
		})
	};
}

function pendingButton(ui, key, title, callback, disabled, busyTitle, options) {
	const label = E('span', {}, title);
	const reserve = E('span', { class: 'dx-action-width', 'aria-hidden': 'true' }, busyTitle);
	const button = actionButton([label, reserve], event => {
		if (ui.pending(key) || button.getAttribute('aria-disabled') === 'true')
			event.preventDefault();
		else
			callback?.(event);
	}, false, options);
	button.dataset.dxAction = key;
	button.actionLabel = title;
	const mounted = document.querySelector(`[data-dx-action="${CSS.escape(key)}"]`);
	// Long-running checks update in place to preserve keyboard focus and scroll.
	button.setPending = (pending, source = button) => {
		const text = pending ? busyTitle : title;
		const previous = source?.actionLabel;
		const changed = source?.isConnected && previous !== text && [title, busyTitle].includes(previous);
		const motion = changed ? labelMotion(source, previous) :
			source !== button && previous === text && source.labelMotion?.active ? source.labelMotion : null;
		button.disabled = !!disabled && !pending;
		if (pending)
			button.setAttribute('aria-disabled', 'true');
		else
			button.removeAttribute('aria-disabled');
		const widthLabel = pending ? title : busyTitle;
		if (reserve.textContent !== widthLabel)
			reserve.textContent = widthLabel;
		if (motion)
			label.replaceChildren(statusTransition(motion.from, text));
		else if (button.actionLabel !== text)
			label.textContent = text;
		button.actionLabel = text;
		if (motion) {
			button.labelMotion = motion;
			motion.play(button);
		}
	};
	button.setPending(ui.pending(key), mounted);
	return button;
}

const motionAllowed = window.matchMedia('(prefers-reduced-motion: no-preference)');

function waitForMotion(element, subtree = true) {
	const animations = element?.getAnimations?.({ subtree }) ?? [];
	return Promise.allSettled(animations.map(animation => animation.finished));
}

// Replaces window.confirm: resolves true on confirm, false on cancel, Escape or a click outside.
function confirmDialog({ title, text, confirm, danger, cancel = 'Отмена', content, onConfirm, onCancelButton, pending }) {
	return new Promise(resolve => {
		const previous = document.activeElement;
		const cancelButton = actionButton(cancel);
		const okButton = actionButton(confirm, null, false, { variant: danger ? 'danger' : 'primary' });
		content?.classList.add('dx-dialog-content');
		const box = E('div', {
			class: 'dx-modal-box', role: content ? 'dialog' : 'alertdialog', 'aria-modal': 'true',
			'aria-labelledby': 'dx-modal-title', ...(text ? { 'aria-describedby': 'dx-modal-text' } : {})
		}, [
			E('h2', { id: 'dx-modal-title', class: 'dx-modal-title' }, title),
			...(text ? [E('p', { id: 'dx-modal-text', class: 'dx-modal-text' }, text)] : []),
			...(content ? [content] : []),
			E('div', { class: 'dx-modal-actions' }, [cancelButton, okButton])
		]);
		const overlay = E('div', { class: 'dx-modal' }, [box]);
		let closed = false, running = false;
		const onKey = event => {
			if (event.key === 'Escape') {
				event.preventDefault();
				close(false);
			} else if (event.key === 'Tab') {
				// Keep keyboard focus inside the dialog.
				event.preventDefault();
				const stops = [...box.querySelectorAll('button:not(:disabled)')];
				if (content && content.scrollHeight > content.clientHeight)
					stops.unshift(content);
				const at = stops.indexOf(document.activeElement);
				const next = at < 0 ? (event.shiftKey ? stops.length - 1 : 0) :
					(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
				stops[next]?.focus();
			}
		};
		const close = async result => {
			if (closed || running)
				return;
			closed = true;
			document.removeEventListener('keydown', onKey, true);
			overlay.classList.remove('dx-modal-open');
			await waitForMotion(overlay);
			overlay.remove();
			previous?.focus?.({ preventScroll: true });
			resolve(result);
		};
		cancelButton.addEventListener('click', () => {
			if (!closed && !running)
				onCancelButton?.();
			close(false);
		});
		okButton.addEventListener('click', async () => {
			if (running || closed)
				return;
			if (onConfirm) {
				running = true;
				cancelButton.disabled = true;
				okButton.setAttribute('aria-disabled', 'true');
				okButton.textContent = pending;
				try {
					if (!await onConfirm())
						return;
				} finally {
					running = false;
					cancelButton.disabled = false;
					okButton.removeAttribute('aria-disabled');
					okButton.textContent = confirm;
				}
			}
			close(true);
		});
		overlay.addEventListener('click', event => { if (event.target === overlay) close(false); });
		document.addEventListener('keydown', onKey, true);
		document.body.appendChild(overlay);
		void overlay.offsetWidth;
		overlay.classList.add('dx-modal-open');
		if (content) {
			const titleEl = box.querySelector('h2');
			titleEl.tabIndex = -1;
			titleEl.focus({ preventScroll: true });
		} else {
			(danger ? cancelButton : okButton).focus();
		}
	});
}

const connectionWarning = 'Соединения прервутся на несколько секунд';
const restartWarning = 'VPN перезапустится, соединения прервутся на несколько секунд';

function confirmRestart(title, confirm = 'Сохранить') {
	return confirmDialog({ title, confirm, text: restartWarning });
}

// A title with its description. The description is a string, an element or a list of them.
function described(title, description, { control, id } = {}) {
	return E('span', { class: 'dx-label' }, [
		control ? E('label', { for: control }, [title]) : title,
		...[description].flat().map(item => typeof item === 'string' ?
			E('span', { class: 'dx-help dx-description', ...(id ? { id } : {}) }, [item]) : item)
	]);
}

// Every setting with a description uses this row. The controls stay on the right.
function settingRow(title, description, controls, { className = '', attributes, ...options } = {}) {
	return E('div', { class: ('dx-row dx-setting ' + className).trim(), ...attributes },
		[described(title, description, options), ...[controls].flat()]);
}

function confirmDeleteList(text = restartWarning) {
	return confirmDialog({ title: 'Удалить список?', text, confirm: 'Удалить', danger: true });
}

function labeled(label, input) {
	// The layout slot can grow, but only the caption should activate the control.
	return [E('span', { class: 'dx-label' }, [E('label', { for: input.id }, [label])]), input];
}

function control(label, values, selected, onChange, disabled, id, placeholder) {
	const { select } = routeControl(values, selected, onChange, disabled, id, placeholder, false);
	return labeled(label, select);
}

// Keep the native picker and its accessible name, but draw the closed value consistently on touch screens.
function touchField(input, className) {
	if (!matchMedia('(pointer: coarse) and (forced-colors: none)').matches)
		return input;
	const caption = E('span', { 'aria-hidden': 'true' });
	input.classList.remove(...className.split(' '));
	return E('span', { class: 'dx-touch-field ' + className }, [caption, input]);
}

function routeControl(values, selected, onChange, disabled, id, placeholder, showCaption = true) {
	const desktop = window.HTMLSelectedContentElement && CSS.supports('appearance', 'base-select') &&
		CSS.supports('selector(::picker(select))') &&
		matchMedia('(hover: hover) and (pointer: fine) and (forced-colors: none)').matches;
	const options = [];
	let group;
	for (const [value, text, meta] of values) {
		const option = E('option', { value }, [text]);
		const icon = meta?.flag || meta?.icon;
		if (icon) {
			option.classList.add(meta.flag ? 'dx-has-flag' : 'dx-has-icon');
			option.style.setProperty('--route-icon', 'url("' + icon + '")');
		}
		if (meta?.group) {
			if (group?.label !== meta.group) {
				group = E('optgroup', { label: meta.group });
				if (desktop)
					group.append(E('legend', {}, meta.group));
				options.push(group);
			}
			group.append(option);
		} else {
			group = null;
			options.push(option);
		}
	}
	if (placeholder && !values.some(([value]) => value === selected))
		options.unshift(E('option', { value: '', disabled: '' }, [placeholder]));
	const select = E('select', { id, class: 'dx-route-select' }, options);
	// In customizable selects, constrain the closed label without clipping the picker.
	if (desktop && select.querySelector('optgroup'))
		select.prepend(buttonControl([E('selectedcontent')], null, false, 'dx-selected-label'));
	select.value = selected;
	select.disabled = !!disabled;
	const field = showCaption ? touchField(select, 'dx-route-select') : select;
	const caption = field !== select && field.firstElementChild;
	const syncSelection = () => {
		const option = select.selectedOptions[0];
		if (caption)
			caption.textContent = option?.textContent ?? '';
		for (const type of ['dx-has-flag', 'dx-has-icon'])
			field.classList.toggle(type, !!option?.classList.contains(type));
		field.style.setProperty('--route-icon', option?.style.getPropertyValue('--route-icon') || '');
	};
	syncSelection();
	if (caption)
		select.addEventListener('input', syncSelection);
	select.addEventListener('change', () => {
		syncSelection();
		onChange(select.value);
	});
	return { field, select };
}

function localSwitch(label, enabled, onChange, disabled, id) {
	const button = switchButton(label, { id, 'aria-checked': String(!!enabled) }, true);
	button.disabled = !!disabled;
	button.addEventListener('click', () => {
		const animate = switchMotion(button);
		const next = button.getAttribute('aria-checked') !== 'true';
		button.setAttribute('aria-checked', String(next));
		animate?.(button);
		onChange(next);
	});
	return button;
}

function switchRow(label, enabled, onChange, disabled, id) {
	return E('div', { class: 'dx-row' }, [
		E('label', { class: 'dx-label', for: id }, label),
		localSwitch(label, enabled, onChange, disabled, id)
	]);
}

function switchButton(label, attributes, small = false) {
	return buttonControl([E('span', { class: 'dx-switch-knob', 'aria-hidden': 'true' })],
		null, false, small ? 'dx-switch dx-switch-small' : 'dx-switch',
		{ role: 'switch', 'aria-label': label, ...attributes });
}

// Compact switches are replaced by the owning view when their state changes.
function compactSwitch(label, id, checked, disabled, onChange, attributes = {}) {
	const button = switchButton(label, { id, 'aria-checked': String(!!checked), ...attributes }, true);
	button.disabled = !!disabled;
	button.addEventListener('click', async () => {
		const animate = switchMotion(button);
		await onChange(!checked);
		const next = document.getElementById(id);
		if (!next || next === button)
			return;
		if (document.activeElement === document.body || document.activeElement === next)
			next.focus({ preventScroll: true });
		animate?.(next);
	});
	return button;
}

function motionTiming(element, ease = '--ease-smooth') {
	if (!element?.animate || !motionAllowed.matches)
		return null;
	const style = getComputedStyle(element);
	const duration = parseFloat(style.getPropertyValue('--duration-normal'));
	const easing = style.getPropertyValue(ease).trim();
	return duration && easing ? { duration, easing } : null;
}

// Reserve only the height the viewport would lose at the bottom of the page.
// The tab contents keep their natural size, including while cards animate.
let reservedPanel;
function clearReserve() {
	if (!reservedPanel)
		return;
	reservedPanel.style.removeProperty('min-height');
	reservedPanel = null;
	window.removeEventListener('scroll', trimReserve);
	window.removeEventListener('resize', clearReserve);
	window.removeEventListener('hashchange', clearReserve);
}

function requiredHeight(panel) {
	const root = document.scrollingElement;
	const remaining = Math.max(0, root.scrollHeight - root.clientHeight - window.scrollY);
	return Math.max(0, panel.getBoundingClientRect().height - remaining);
}

function trimReserve() {
	const panel = reservedPanel;
	if (!panel)
		return;
	if (!panel.isConnected || window.scrollY <= 0)
		return clearReserve();
	const height = requiredHeight(panel);
	if (!resizing && height <= panel.firstElementChild.getBoundingClientRect().height + 0.5)
		return clearReserve();
	panel.style.minHeight = height + 'px';
}

function reserveBottom(element) {
	const panel = element.closest('.dx-panel');
	if (!panel || window.scrollY <= 0)
		return;
	if (reservedPanel !== panel) {
		clearReserve();
		reservedPanel = panel;
		window.addEventListener('scroll', trimReserve, { passive: true });
		window.addEventListener('resize', clearReserve);
		window.addEventListener('hashchange', clearReserve);
	}
	trimReserve();
}

// Chrome may restore a previous scroll position as the document grows again.
// Keep manual scrolling available and release the guard after overlapping changes.
let resizing = 0;
function suspendAnchoring(element) {
	resizing++;
	document.documentElement.classList.add('dx-resizing');
	reserveBottom(element);
	requestAnimationFrame(async () => {
		await waitForMotion(element, false);
		requestAnimationFrame(() => {
			resizing--;
			if (!resizing) {
				trimReserve();
				document.documentElement.classList.remove('dx-resizing');
			}
		});
	});
}

// Capture the visible height before LuCI replaces the card, including mid-transition.
function heightMotion(element) {
	if (element)
		suspendAnchoring(element);
	return captureHeight(element);
}

function captureHeight(element) {
	// Match the CSS transition of expandable lists.
	const timing = motionTiming(element, '--ease-standard');
	if (!timing)
		return null;
	const height = getComputedStyle(element).height;
	return next => {
		const target = next && getComputedStyle(next).height;
		if (target && target !== height) {
			if (next !== element)
				suspendAnchoring(next);
			return next.animate([{ height }, { height: target }], timing);
		}
	};
}

// Redraw the page while one card changes its height smoothly and its new content fades in.
function redrawCard(find, draw, entering) {
	const previous = find();
	const resize = heightMotion(previous);
	const incoming = previous && entering(previous);
	draw();
	const next = find();
	if (!next || !resize)
		return;
	for (const element of incoming(next))
		element.classList.add('dx-tab-enter');
	return resize(next);
}

// Errors, update notices and check results change the height of their card. After a redraw
// move every such card smoothly and fade the new messages in, whichever action they belong to.
const resultSelector = '.dx-action-error, .dx-update, .dx-proxy-result, [data-dx-result]';
function redrawResults(panel, draw) {
	const cards = () => [...panel.querySelectorAll('.dx-card')];
	const results = card => [...card.querySelectorAll(resultSelector)];
	const previous = cards().map(card => ({
		shown: results(card).map(element => element.textContent), resize: captureHeight(card)
	}));
	// Removing a message at the bottom of the page must not move the rest of it.
	if (previous.some(({ shown }) => shown.length))
		suspendAnchoring(panel);
	draw();
	const next = cards();
	if (next.length !== previous.length)
		return;
	next.forEach((card, i) => {
		const { shown, resize } = previous[i];
		const current = results(card);
		const incoming = current.filter(element => !shown.includes(element.textContent));
		if (!resize || (!incoming.length && current.length === shown.length))
			return;
		for (const element of incoming) {
			if (!incoming.some(other => other !== element && element.contains(other)))
				element.classList.add('dx-tab-enter');
		}
		resize(card);
	});
}

function disclosure(key, content, open, onChange) {
	const body = E('div', { class: 'dx-list-body', id: 'dx-list-body-' + key }, [content]);
	const toggle = buttonControl([E('span', { class: 'dx-chevron', 'aria-hidden': 'true' })], () => {
		suspendAnchoring(body);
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

function switchMotion(button) {
	const timing = motionTiming(button);
	if (!timing)
		return null;
	const backgroundColor = getComputedStyle(button).backgroundColor;
	const transform = getComputedStyle(button.firstElementChild).transform;
	return updated => {
		const knob = updated.firstElementChild;
		for (const animation of [...updated.getAnimations(), ...knob.getAnimations()])
			animation.cancel();
		updated.animate([{ backgroundColor }, { backgroundColor: getComputedStyle(updated).backgroundColor }], timing);
		knob.animate([{ transform }, { transform: getComputedStyle(knob).transform }], timing);
	};
}

function segments(label, options, selected, onChange, { key, disabled, busy = false }) {
	return E('div', { class: 'dx-support-modes', role: 'group', 'aria-label': label,
		'aria-busy': String(busy) }, options.map(([value, title]) => {
		const button = buttonControl(title, () => {
			if (!busy && value !== selected)
				onChange(value);
		}, disabled(value), 'dx-support-segment');
		button.dataset.dxAction = key + value;
		button.setAttribute('aria-pressed', String(value === selected));
		if (busy)
			button.setAttribute('aria-disabled', 'true');
		return button;
	}));
}

function checkDescription(compact, full) {
	return [
		E('span', { class: 'dx-check-compact' }, compact),
		E('span', { class: 'dx-check-full' }, full)
	];
}

function actionRow(description, button, attributes = {}) {
	return E('div', { class: 'dx-row dx-check-intro' }, [
		E('span', { class: 'dx-help dx-check-summary', ...attributes }, description),
		button
	]);
}

// Searches and the log already have a container with its own spacing.
function emptyList(message, { inline = false } = {}) {
	const text = E('span', { class: 'dx-help dx-empty-list' }, [message].flat());
	return inline ? text : E('div', { class: 'dx-row' }, [text]);
}

function listIntro(message, button, hasItems) {
	return actionRow(hasItems ? message : emptyList(message, { inline: true }), button);
}

function section(title, rows, action) {
	return E('section', { class: 'dx-section' }, [
		E('div', { class: 'dx-section-head' }, [E('h2', {}, title), ...(action ? [action] : [])]),
		E('div', { class: 'dx-card' }, rows)
	]);
}

function dot(color) {
	return E('span', { class: `dx-dot dx-${color}`, 'aria-hidden': 'true' });
}

function row(label, value, leading) {
	return E('div', { class: 'dx-row' }, [
		...(leading ? [leading] : []), E('span', { class: 'dx-label' }, [label]),
		E('span', { class: 'dx-value' }, [value])
	]);
}

// Shows where a link from another tab has led. Only the color changes, so this also stays with reduced motion.
function highlight(element) {
	const color = 'var(--switch-on)';
	// A row has no border of its own.
	const [rest, glow] = element.matches('.dx-card') ? [{}, { borderColor: color }] :
		['transparent', color].map(value => ({ boxShadow: 'inset 0 0 0 1px ' + value }));
	element.animate([rest, { ...glow, offset: .2 }, { ...glow, offset: .6 }, rest], { duration: 2200, easing: 'ease-in-out' });
}

// The dashboard draws the tab first because its listener was added earlier.
function openTab(hash, find, block, done) {
	window.addEventListener('hashchange', () => requestAnimationFrame(() => {
		const target = find();
		if (!target?.isConnected)
			return;
		let timer;
		// Focus would stop the smooth scrolling, so it waits for the end.
		const finish = () => {
			window.clearTimeout(timer);
			document.removeEventListener('scroll', wait);
			document.removeEventListener('scrollend', finish);
			if (target.isConnected)
				done(target);
		};
		const wait = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(finish, 1200);
		};
		document.addEventListener('scroll', wait, { once: true });
		document.addEventListener('scrollend', finish);
		// The target can already be in place, then nothing scrolls.
		timer = window.setTimeout(finish, 200);
		target.scrollIntoView({ block, behavior: motionAllowed.matches ? 'smooth' : 'instant' });
	}), { once: true });
	window.location.hash = hash;
}

function linkRow(label, href, value, attributes = {}) {
	return E('a', { class: 'dx-row dx-link-row', href, ...attributes }, [
		E('span', { class: 'dx-label' }, label),
		...(value ? [value] : []),
		E('span', { class: 'dx-chevron', 'aria-hidden': 'true' })
	]);
}

function finishStatusFade(element, finish) {
	element.addEventListener('animationend', finish, { once: true });
	element.addEventListener('animationcancel', finish, { once: true });
}

function statusTransition(previous, value) {
	if (previous == null || previous === value || !motionAllowed.matches)
		return value;
	const incoming = E('span', { class: 'dx-check-incoming' }, value);
	// A redraw can reattach the same indicator. Only animate a new label once.
	finishStatusFade(incoming, () => incoming.classList.remove('dx-check-incoming'));
	// An empty outgoing grid item shifts the text baseline until the fade ends.
	if (previous === '')
		return incoming;
	const outgoing = E('span', { class: 'dx-check-outgoing', 'aria-hidden': 'true' }, previous);
	finishStatusFade(outgoing, () => outgoing.remove());
	return E('span', { class: 'dx-check-swap' }, [outgoing, incoming]);
}

function latencyValue() {
	const value = E('span', { class: 'dx-latency' });
	let previous;
	value.update = ({ ms, error, waiting, placeholder = '' }) => {
		const measured = Number.isFinite(ms);
		const label = measured ? Math.round(ms).toLocaleString('ru-RU') + ' мс' : error || placeholder;
		const tone = measured ? (ms > 800 ? 'slow' : ms > 400 ? 'medium' : 'fast') : error ? 'slow' : '';
		if (value.dataset.tone !== tone)
			value.dataset.tone = tone;
		if (waiting) {
			if (previous !== null) {
				value.replaceChildren(E('span', { class: 'dx-latency-dots', role: 'img', 'aria-label': 'Проверяем' },
					[0, 1, 2].map(() => E('span'))));
				previous = null;
			}
		} else if (previous !== label) {
			value.replaceChildren(statusTransition(previous === null ? '' : previous, label));
			previous = label;
		}
	};
	return value;
}

function checkedServices(catalog, ui, { checking, blocked = false, placeholder = '' }) {
	if (!catalog?.length)
		return [emptyList('Нет сервисов для проверки')];
	const curlErrors = { 6: 'Ошибка DNS', 7: 'Нет соединения', 28: 'Таймаут', 35: 'Ошибка TLS' };
	const indicators = ui.serviceIndicators ??= new Map();
	return catalog.map(({ id, label }) => {
		if (!indicators.has(id)) {
			const value = latencyValue();
			const marker = dot('neutral');
			const update = (check, pending, empty) => {
				const available = check && check.state !== 'vpn_off';
				const ok = available && check.ok && Number.isFinite(check.ms);
				const error = !available || ok ? '' : check.exitcode ? curlErrors[check.exitcode] ?? 'Ошибка curl ' + check.exitcode :
					check.code ? 'HTTP ' + check.code : 'Нет ответа';
				value.update({ ms: ok ? check.ms : null, error, waiting: pending && !check, placeholder: empty });
				marker.className = 'dx-dot dx-' + (!available ? 'neutral' : ok ? 'good' : 'bad');
			};
			indicators.set(id, { value, marker, update });
		}
		const indicator = indicators.get(id);
		indicator.update(blocked ? null : ui.services?.[id], checking, placeholder);
		return row(label, indicator.value, indicator.marker);
	});
}

async function copyText(text, container) {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {}
	if (!container.isConnected)
		return false;
	const previous = document.activeElement;
	const field = E('textarea', { class: 'dx-copy-status', readonly: '', tabindex: '-1' });
	field.value = text;
	container.append(field);
	try {
		field.focus({ preventScroll: true });
		field.select();
		return document.execCommand('copy');
	} catch {
		return false;
	} finally {
		field.remove();
		previous?.focus({ preventScroll: true });
	}
}

function copyButton({ action, label, success, copy, disabled, text, feedbackMs }) {
	const status = E('span', { class: 'dx-copy-status', role: 'status' });
	const icon = 'dx-swap-icon dx-copy-icon';
	const content = text ? [buttonIcon(icon), typeof text === 'string' ? E('span', {}, [text]) : text] : '';
	let timer;
	const button = actionButton(content, async () => {
		if (!await copy(button) || !button.isConnected)
			return;
		window.clearTimeout(timer);
		button.classList.add('dx-copied');
		status.textContent = button.title = success;
		timer = window.setTimeout(() => {
			button.classList.remove('dx-copied');
			button.title = label;
			status.textContent = '';
		}, feedbackMs);
	}, disabled, { className: 'dx-copy ' + (text ? 'dx-button-labeled' : 'dx-sub-copy ' + icon) });
	button.dataset.dxAction = action;
	button.setAttribute('aria-label', label);
	button.title = label;
	return [button, status];
}

function editButton(label, callback, disabled, extraClass = '') {
	const button = buttonControl('', callback, disabled, 'dx-sub-edit' + extraClass);
	button.title = label;
	button.setAttribute('aria-label', label);
	return button;
}

function editInput(id, label, value, options) {
	const input = E('input', { id, class: 'dx-input', 'aria-label': label,
		autocomplete: 'off', spellcheck: 'false', ...options });
	input.value = value;
	return input;
}

// Inline draft names share the subscription pencil and keyboard behavior.
function editableName({ id, label, action, read, change, fallback, disabled, fieldClass, textClass,
	onDisplay, onClick, initial = false, prefillFallback = false }) {
	const field = E('div', { class: 'dx-sub-field dx-editable-name ' + fieldClass });
	const caption = E('span', { class: textClass || '' });
	if (onClick)
		caption.addEventListener('click', onClick);
	const display = E('span', { class: 'dx-sub-link dx-sub-display' }, [caption]);
	const pencil = editButton(action, () => start(true), disabled);
	pencil.id = id + '-edit';
	const show = () => {
		caption.textContent = read().trim() || fallback;
		pencil.setAttribute('aria-label', pencil.title = action + ' «' + caption.textContent + '»');
		field.replaceChildren(display, ...(L.hasViewPermission() ? [pencil] : []));
		onDisplay?.(caption.textContent);
	};
	const start = focus => {
		const previous = read();
		const prefilled = prefillFallback && !previous;
		const input = editInput(id, label, prefilled ? fallback : previous, {
			class: 'dx-input dx-sub-link', maxlength: 40, placeholder: fallback
		});
		input.disabled = disabled;
		input.addEventListener('input', () => change(prefilled && input.value.trim() === fallback ? '' : input.value));
		input.addEventListener('blur', show, { once: true });
		const finish = () => {
			input.blur();
			pencil.focus({ preventScroll: true });
		};
		editKeys(input, input, finish, () => {
			change(previous);
			finish();
		});
		field.replaceChildren(input);
		if (focus) {
			input.focus({ preventScroll: true });
			input.setSelectionRange(input.value.length, input.value.length);
		}
	};
	show();
	if (initial && L.hasViewPermission())
		start(false);
	return field;
}

function editKeys(field, input, accept, cancel) {
	field.addEventListener('keydown', event => {
		if (event.isComposing || input.readOnly || input.disabled)
			return;
		if (event.key === 'Enter' && event.target === input) {
			event.preventDefault();
			accept();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			cancel();
		}
	});
}

return baseclass.extend({
	compactSwitch, heightMotion, redrawCard, redrawResults, suspendAnchoring, disclosure, confirmDialog, control, routeControl, touchField, copyButton, copyText, motionAllowed,
	buttonControl, actionButton, pendingButton, actionRow, emptyList, listIntro, segments, checkDescription, editKeys, editButton, editableName, section, editInput, statusTransition, row, dot, linkRow,
	latencyValue, checkedServices, confirmDeleteList, confirmRestart, labeled, described, settingRow, localSwitch, switchRow,
	connectionWarning, motionTiming, waitForMotion, openTab, highlight
});
