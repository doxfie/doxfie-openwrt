'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.api as dxApi';

const {
	copyButton, copyText, motionAllowed, buttonControl, actionButton, editKeys, editButton, section, editInput
} = dxComponents;
const { manage, send } = dxApi;

function subscriptionCopy(url, ui) {
	return copyButton({
		action: 'subscription_copy', label: 'Копировать ссылку подписки', success: 'Ссылка скопирована',
		feedbackMs: 2000,
		copy: async button => {
			const ok = await copyText(ui.subscriptionEditing ? ui.subscriptionUrl : url, button.parentElement);
			if (!ok && button.isConnected)
				ui.notify('Не удалось скопировать ссылку.');
			return ok;
		}
	});
}

// The link switches between a div and an input. Start the new elements at
// the visible colors and icon opacity, even when a transition is interrupted.
function subscriptionMotion(container) {
	const selector = '.dx-sub-link-row .dx-sub-link';
	const link = container.querySelector(selector);
	if (!link || !motionAllowed.matches)
		return null;
	const { borderTopColor, color } = getComputedStyle(link);
	const icon = link.parentElement.querySelector('.dx-sub-edit');
	const checkOpacity = icon && getComputedStyle(icon, '::after').opacity;
	const iconColor = icon && getComputedStyle(icon).color;
	return () => {
		const next = container.querySelector(selector);
		if (!next)
			return;
		const button = icon && next.parentElement.querySelector('.dx-sub-edit');
		if (button) {
			button.style.setProperty('--check-opacity', checkOpacity);
			button.style.color = iconColor;
		}
		next.style.borderColor = borderTopColor;
		next.style.color = color;
		void getComputedStyle(next).borderTopColor;
		next.style.removeProperty('border-color');
		next.style.removeProperty('color');
		if (button) {
			button.style.removeProperty('--check-opacity');
			button.style.removeProperty('color');
		}
	};
}

function subscriptionLinkRow(data, ui, canEdit, saveError) {
	const link = ui.subscriptionLink;
	const url = link?.url ?? '';
	const field = E('div', { class: 'dx-sub-field' });
	if (canEdit)
		field.classList.add('dx-sub-editable');
	if (canEdit && ui.subscriptionEditing) {
		const input = subscriptionInput(ui, true);
		field.append(input);
		const save = buttonControl('', () => {
			if (ui.busy || !input.value.trim())
				return;
			if (input.value.trim() === url)
				return ui.cancelSubscriptionEdit();
			ui.subscriptionUrl = input.value;
			ui.connectSubscription();
		}, ui.busy || !input.value.trim(), 'dx-sub-edit dx-swap-icon dx-sub-save');
		save.dataset.dxAction = 'subscription_save';
		save.title = ui.pending('subscription_save') ? 'Обновляем подписку…' : 'Сохранить и обновить подписку';
		save.setAttribute('aria-label', save.title);
		field.append(save);
		if (saveError)
			input.setAttribute('aria-describedby', saveError.id);
		input.addEventListener('input', () => {
			save.disabled = ui.busy || !input.value.trim();
			if (saveError) {
				ui.setError('subscription_save');
				saveError.remove();
				input.removeAttribute('aria-describedby');
			}
		});
		editKeys(field, input, () => save.click(), () => ui.cancelSubscriptionEdit());
	} else {
		const display = url || (link?.loading ? 'Загружаем…' : data.has_subscription ? '••••••••••••' : 'Не настроена');
		field.append(E('div', { class: 'dx-input dx-sub-link dx-sub-display' }, display));
	}
	if (canEdit && !ui.subscriptionEditing) {
		const edit = editButton('Редактировать ссылку подписки', () => ui.startSubscriptionEdit(url),
			ui.busy || link?.loading, ' dx-swap-icon');
		edit.dataset.dxAction = 'subscription_edit';
		edit.title = 'Редактировать ссылку';
		field.append(edit);
	}
	return E('div', { class: 'dx-row dx-sub-link-row' + (ui.subscriptionEditing ? ' dx-sub-editing' : '') }, [
		field, ...(url ? subscriptionCopy(url, ui) : []),
		...(ui.subscriptionEditing ? [actionButton('Отмена', () => ui.cancelSubscriptionEdit(), ui.busy)] : []),
		...(saveError ? [saveError] : [])
	]);
}

function refreshSubscriptionButton(ui, disabled, { label = 'Обновить сейчас', icon = 'rotate-cw' } = {}) {
	return ui.action('subscription_refresh', label,
		() => ui.run('subscription_refresh', {}, 'Подписка обновлена'), disabled, 'Обновляем…', { icon });
}

function openSubscription(data, ui) {
	const current = data.management.subscription;
	const canEdit = L.hasViewPermission();
	const canRefresh = canEdit && current.refreshable && data.has_subscription;
	const updated = current.updated ? new Date(current.updated * 1000) : null;
	const error = ui.errorMessage('subscription_save');
	const saveError = error ? E('div', {
		id: 'dx-sub-save-error', class: 'dx-help dx-sub-save-error', role: 'alert'
	}, error) : null;
	const rows = [
		subscriptionLinkRow(data, ui, canEdit, saveError),
		...ui.errors('subscription_link'),
		...(updated || canRefresh ? [E('div', { class: 'dx-row dx-sub-updated' }, [
			E('span', { class: 'dx-label dx-sub-updated-label' }, [
				E('span', {}, 'Обновлена'),
				updated ? E('time', { datetime: updated.toISOString() }, updated.toLocaleString('ru-RU')) : E('span', {}, '—')
			]),
			...(canRefresh ? [refreshSubscriptionButton(ui, ui.busy || ui.subscriptionEditing)] : [])
		])] : []),
		...ui.errors('subscription_refresh')
	];
	return section('Подписка', rows);
}

function subscriptionInput(ui, inline = false) {
	const input = editInput(inline ? 'dx-sub-edit-input' : 'dx-sub-url', 'Ссылка подписки', ui.subscriptionUrl, {
		placeholder: 'https://sub.doxfie.top/…',
		...(inline ? { type: 'text', inputmode: 'url', class: 'dx-input dx-sub-link' } : { type: 'url' })
	});
	if (inline)
		input.readOnly = ui.busy;
	else
		input.disabled = ui.busy;
	input.addEventListener('input', () => { ui.subscriptionUrl = input.value; });
	return input;
}

function wizardSubscription(ui, connected) {
	if (connected)
		return E('section', { class: 'dx-card dx-row dx-wizard-sub-connected' }, [
			E('span', { class: 'dx-label' }, 'Подписка подключена'),
			actionButton('Далее', () => ui.goToWizardStep(2), ui.busy, { variant: 'primary' })
		]);
	const input = subscriptionInput(ui);
	input.setAttribute('aria-describedby', 'dx-wizard-sub-hint');
	const next = ui.action('subscription_save', 'Далее', ui.connectSubscription, ui.busy, 'Подключаем…', { variant: 'primary' });
	next.disabled = ui.busy || !ui.subscriptionUrl.trim();
	input.addEventListener('input', () => { next.disabled = !input.value.trim(); });
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			if (!next.disabled)
				next.click();
		}
	});
	const error = ui.errorMessage('subscription_save');
	return E('section', { class: 'dx-card dx-wizard-field', 'aria-labelledby': 'dx-wizard-sub-label' }, [
		E('label', { id: 'dx-wizard-sub-label', for: 'dx-sub-url' }, 'Ссылка подписки'),
		E('p', { class: 'dx-help', id: 'dx-wizard-sub-hint' }, 'Скопируйте ссылку на подписку и вставьте её в поле ниже'),
		E('div', { class: 'dx-wizard-sub-entry' }, [input, next]),
		...(error ? [E('div', { class: 'dx-action-error dx-help', role: 'alert' }, error)] : [])
	]);
}

function bindSubscription(ui) {
	ui.subscriptionUrl = '';
	ui.subscriptionEditing = false;

	const syncSubscriptionLink = async show => {
		if (!show) {
			ui.subscriptionLink = null;
			ui.setError('subscription_link');
			return;
		}
		if (ui.subscriptionLink)
			return;
		const link = ui.subscriptionLink = { loading: true };
		try {
			const { url } = await manage('subscription_link', {});
			if (ui.subscriptionLink === link && typeof url === 'string' && url)
				link.url = url;
		} catch {
			if (ui.subscriptionLink === link)
				ui.setError('subscription_link', 'Не удалось прочитать ссылку подписки.');
		} finally {
			if (ui.subscriptionLink === link) {
				link.loading = false;
				ui.draw();
			}
		}
	};

	ui.subscriptionChanged = () => ui.subscriptionUrl !== ui.originalSubscription;
	const cancelOutsideSubscription = event => {
		if (!ui.busy && !ui.subscriptionChanged() && !event.target.closest('.dx-sub-link-row'))
			ui.cancelSubscriptionEdit(false);
	};
	ui.startSubscriptionEdit = url => {
		ui.subscriptionUrl = url;
		ui.originalSubscription = url;
		ui.subscriptionEditing = true;
		document.addEventListener('click', cancelOutsideSubscription);
		ui.setError('subscription_save');
		ui.draw();
		ui.panel.querySelector('#dx-sub-edit-input')?.focus({ preventScroll: true });
	};
	ui.cancelSubscriptionEdit = (restoreFocus = true) => {
		document.removeEventListener('click', cancelOutsideSubscription);
		ui.subscriptionEditing = false;
		ui.originalSubscription = ui.subscriptionUrl = '';
		ui.setError('subscription_save');
		ui.draw();
		if (restoreFocus)
			ui.focusAction('subscription_edit');
	};
	ui.connectSubscription = async () => {
		const url = ui.subscriptionUrl.trim();
		if (!url)
			return;
		const reply = await ui.run('subscription_save', {}, 'Подписка сохранена', {
			start: async () => {
				const preview = await send('subscription_preview', { url });
				return preview.state === 'preview' ?
					send('subscription_save', { receipt: preview.receipt }) : preview;
			}
		});
		if (['done', 'restart_failed'].includes(reply?.state)) {
			const wasEditing = ui.subscriptionEditing;
			document.removeEventListener('click', cancelOutsideSubscription);
			ui.subscriptionEditing = false;
			ui.originalSubscription = ui.subscriptionUrl = '';
			ui.draw();
			if (wasEditing)
				ui.focusAction('subscription_edit');
		}
	};

	return syncSubscriptionLink;
}

return baseclass.extend({
	openSubscription, refreshSubscriptionButton, wizardSubscription, subscriptionMotion,
	bindSubscription
});
