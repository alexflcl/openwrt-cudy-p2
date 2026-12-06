"use strict";
"require view";
"require poll";
"require rpc";
"require form";
"require fs";
"require ui";
"require uci";

const readTelemetry = rpc.declare({ object: 'p2modem', method: 'telemetry', expect: { '': {} } });
const changeSim = rpc.declare({ object: 'p2modem', method: 'sim', params: ['action', 'pin', 'new_pin'], expect: { '': {} } });
const simActions = {
	unlock: _('Introducir PIN'),
	unblock: _('Desbloquear con PUK'),
	change: _('Cambiar PIN'),
	enable: _('Activar solicitud de PIN'),
	disable: _('Desactivar solicitud de PIN')
};

function modeInfo(mode) {
	if (mode === 'wan-primary')
		return 'WAN=10 / SIM=20';
	if (mode === 'wan-as-lan')
		return 'SIM=10 / WAN puenteado a LAN';
	return 'SIM=10 / WAN=30';
}

function ratInfo(mode) {
	if (mode === '4g')
		return 'Solo 4G/LTE';
	if (mode === '5g')
		return 'Preferencia 5G';
	return 'Automatico';
}

return view.extend({
	load: function() {
		return uci.load('p2modem');
	},
	showSimDialog: function(action) {
		const usesPuk = action === 'unblock';
		const needsNewPin = usesPuk || action === 'change';
		const input = (max) => E('input', {
			type: 'password', inputmode: 'numeric', maxlength: max, autocomplete: 'off'
		});
		const pin = input(8);
		const newPin = input(8);
		const confirmPin = input(8);
		const feedback = E('p', { role: 'status' });
		const button = E('button', { 'class': 'btn cbi-button-positive', click: async () => {
			const valid = /^[0-9]{4,8}$/;
			if (!(usesPuk ? /^[0-9]{8}$/ : valid).test(pin.value) ||
			    (needsNewPin && (!valid.test(newPin.value) || newPin.value !== confirmPin.value))) {
				feedback.textContent = _('Comprueba el formato y la confirmación del PIN.');
				return;
			}
			button.disabled = true;
			cancel.disabled = true;
			try {
				const request = changeSim(action, pin.value, needsNewPin ? newPin.value : '');
				pin.value = newPin.value = confirmPin.value = '';
				const response = await request;
				if (response.result === 'ok') {
					ui.hideModal();
					ui.addNotification(null, E('p', _('Operación de SIM completada.')));
				} else {
					feedback.textContent = {
						busy: _('El módem está ocupado. Espera al próximo estado.'),
						state: _('El estado de la SIM cambió. Cierra el diálogo y revisa el estado.'),
						invalid: _('Formato de PIN o PUK inválido.')
					}[response.result] || _('El módem no confirmó la operación. Revisa el estado antes de intentar otra vez.');
				}
			} catch (error) {
				feedback.textContent = _('Se perdió la respuesta. Revisa el estado de la SIM antes de intentar otra vez.');
			} finally {
				cancel.disabled = false;
			}
		} }, _('Confirmar'));
		const cancel = E('button', { 'class': 'btn', click: ui.hideModal }, _('Cerrar'));
		const fields = [E('p', {}, E('label', {}, [usesPuk ? _('PUK') : _('PIN actual'), ' ', pin]))];
		if (needsNewPin) {
			fields.push(E('p', {}, E('label', {}, [_('Nuevo PIN'), ' ', newPin])));
			fields.push(E('p', {}, E('label', {}, [_('Confirmar nuevo PIN'), ' ', confirmPin])));
		}
		fields.push(E('p', {}, _('Un código incorrecto consume un intento de la SIM.')));
		fields.push(feedback, E('div', { 'class': 'right' }, [cancel, ' ', button]));
		ui.showModal(simActions[action], fields);
	},
	renderTelemetry: function() {
		const fields = [
			['sim', _('Estado de la SIM')],
			['pin_lock', _('Solicitud de PIN')],
			['retries', _('Intentos restantes (si el módem los informa)')],
			['registration', _('Registro LTE')],
			['operator', _('Operador')],
			['rssi', _('RSSI')],
			['connection', _('Conexión móvil')],
			['route', _('Ruta activa')],
			['rx_bytes', _('Datos recibidos desde que se creó la interfaz')],
			['tx_bytes', _('Datos enviados desde que se creó la interfaz')],
			['cell', _('Celda (respuesta del módem)')]
		];
		const values = {};
		const rows = fields.map(([key, label]) => {
			values[key] = E('div', { 'class': 'td', style: 'white-space: pre-wrap; overflow-wrap: anywhere' }, '—');
			return E('div', { 'class': 'tr' }, [E('div', { 'class': 'td' }, label), values[key]]);
		});
		const actions = E('div', { 'class': 'cbi-page-actions' });
		const updated = E('p', { role: 'status' }, _('Consultando el módem…'));
		let lastUpdate = '';
		const refresh = async () => {
			try {
				const data = await readTelemetry();
				if (data.busy) {
					updated.textContent = lastUpdate + ' · ' + _('Módem ocupado');
					return;
				}
				if (!data.sim)
					throw new Error();
				const states = { READY: _('Lista'), 'SIM PIN': _('Requiere PIN'), 'SIM PUK': _('Requiere PUK'), unavailable: _('Sin respuesta'), absent: _('Sin SIM') };
				const chosen = /^\d+,\d+,"([^"]+)"/.exec(data.operator || '');
				const retries = Array.from((data.retries || '').matchAll(/"(SIM PIN|SIM PUK)"\s*,\s*(\d+)/g),
					(match) => match[1] + ': ' + match[2]).join(' · ');
				const registration = /^\d+,(\d+)/.exec(data.registration || '');
				const registrationStates = {
					0: _('Sin registrar'), 1: _('Registrado'), 2: _('Buscando red'),
					3: _('Registro rechazado'), 4: _('Desconocido'), 5: _('Registrado en itinerancia')
				};
				const format = {
					retries,
					registration: registration ? registrationStates[registration[1]] : null,
					sim: states[data.sim] || data.sim,
					pin_lock: { '0': _('Desactivada'), '1': _('Activada') }[data.pin_lock],
					operator: chosen ? chosen[1] : data.operator,
					connection: { true: _('Conectada'), false: _('Desconectada') }[data.connection],
					rssi: typeof data.rssi === 'number' ? data.rssi + ' dBm' : null,
					rx_bytes: data.rx_bytes != null ? '%1024.2mB'.format(Number(data.rx_bytes)) : null,
					tx_bytes: data.tx_bytes != null ? '%1024.2mB'.format(Number(data.tx_bytes)) : null
				};
				fields.forEach(([key]) => {
					values[key].textContent = (key in format ? format[key] : data[key]) || '—';
				});
				const available = {
					'SIM PIN': ['unlock'], 'SIM PUK': ['unblock'],
					READY: ['change'].concat(data.pin_lock === '1' ? ['disable'] : data.pin_lock === '0' ? ['enable'] : [])
				}[data.sim] || [];
				const key = available.join(',');
				if (actions.dataset.available !== key) {
					actions.dataset.available = key;
					actions.replaceChildren(...available.map(action => E('button', {
						'class': 'btn cbi-button', click: () => this.showSimDialog(action)
					}, simActions[action])));
				}
				lastUpdate = _('Última lectura a las %s').format(new Date().toLocaleTimeString());
				updated.textContent = lastUpdate;
			} catch (error) {
				updated.textContent = (lastUpdate ? lastUpdate + ' · ' : '') + _('Lectura no disponible');
			}
		};
		poll.add(refresh, 10);
		return E('section', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Conexión móvil y SIM')), updated,
			E('div', { 'class': 'table' }, rows), actions
		]);
	},
	handleAction: function(action, extra) {
		var args = [ action ];
		if (extra)
			args.push(extra);

		return fs.exec_direct('/usr/bin/p2modemctl', args, 'text').then(function(res) {
			ui.showModal(_('P2 Modem: %s').format(action), [
				E('pre', { 'style': 'white-space: pre-wrap' }, [ res || _('No output') ]),
				E('div', { 'class': 'right' }, [ E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ]) ])
			]);
		}).catch(function(err) {
			ui.addNotification(null, E('p', err.message || err));
		});
	},
	render: function(data) {
		var currentMode = uci.get('p2modem', 'main', 'wan_mode') || 'sim-primary';
		var currentRat = uci.get('p2modem', 'main', 'rat_pref') || 'auto';
		var m = new form.Map('p2modem', _('Configuración'), _('Guarda y aplica los ajustes en LuCI. Después pulsa Aplicar perfil de red para cambiar WAN y radio.'));
		var s = m.section(form.TypedSection, 'settings', _('Ajustes'));
		s.anonymous = true;
		s.addremove = false;
		var o;
		o = s.option(form.Flag, 'enabled', _('Activado en arranque')); o.default = '1';
		o = s.option(form.Value, 'apn', _('APN')); o.placeholder = 'internet'; o.rmempty = false;
		o = s.option(form.ListValue, 'pdp_type', _('Tipo PDP')); o.value('IP'); o.value('IPV4V6'); o.default = 'IP';
		o = s.option(form.Value, 'at_port', _('Puerto AT')); o.placeholder = '/dev/stty_nr31';
		o = s.option(form.Value, 'data_if', _('Interfaz de datos')); o.placeholder = 'pcie0';
		o = s.option(form.Value, 'dummy_if', _('Interfaz dummy')); o.placeholder = 'sipa_dummy0';
		o = s.option(form.Value, 'wwan_iface', _('Interfaz OpenWrt')); o.placeholder = 'wwan';
		o = s.option(form.ListValue, 'wan_mode', _('Modo WAN'));
		o.value('sim-primary', _('SIM principal, WAN secundaria'));
		o.value('wan-primary', _('WAN principal, SIM secundaria'));
		o.value('wan-as-lan', _('SIM principal, WAN como LAN'));
		o.default = 'sim-primary';
		o = s.option(form.DummyValue, '_metric_info', _('Prioridad guardada'));
		o.cfgvalue = function() { return modeInfo(currentMode); };
		o = s.option(form.DummyValue, '_port_info', _('Puertos fisicos'));
		o.cfgvalue = function() {
			return currentMode === 'wan-as-lan' ? 'LAN + WAN unidos al bridge LAN' : 'Solo LAN en bridge; WAN separado';
		};
		o = s.option(form.ListValue, 'rat_pref', _('Modo radio'));
		o.value('auto', _('Automatico'));
		o.value('4g', _('Solo 4G'));
		o.value('5g', _('Preferir 5G'));
		o.default = 'auto';
		o = s.option(form.DummyValue, '_rat_info', _('Preferencia guardada'));
		o.cfgvalue = function() { return ratInfo(currentRat); };
		return m.render().then(L.bind(function(nodes) {
			nodes.prepend(this.renderTelemetry());
			nodes.appendChild(E('div', { 'class': 'cbi-page-actions' }, [
				E('button', { 'class': 'btn cbi-button cbi-button-action important', 'click': ui.createHandlerFn(this, 'handleAction', 'connect') }, [ _('Connect SIM') ]),
				' ',
				E('button', { 'class': 'btn cbi-button cbi-button-action', 'click': ui.createHandlerFn(this, 'handleAction', 'disconnect') }, [ _('Disconnect SIM') ]),
				' ',
				E('button', { 'class': 'btn cbi-button', 'click': ui.createHandlerFn(this, 'handleAction', 'status') }, [ _('Diagnóstico de red') ]),
				' ',
				E('button', { 'class': 'btn cbi-button', 'click': ui.createHandlerFn(this, 'handleAction', 'apply-settings') }, [ _('Aplicar perfil de red') ])
			]));
			return nodes;
		}, this));
	}
});
