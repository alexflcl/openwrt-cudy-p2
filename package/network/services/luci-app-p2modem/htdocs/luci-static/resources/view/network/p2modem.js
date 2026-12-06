"use strict";
"require view";
"require dom";
"require form";
"require fs";
"require ui";
"require uci";
"require poll";
"require rpc";
const readTelemetry = rpc.declare({ object: 'p2modem', method: 'telemetry', params: ['details_for'], expect: { '': {} } });
const changeSim = rpc.declare({ object: 'p2modem', method: 'sim', params: ['action', 'pin', 'new_pin'], expect: { '': {} } });
const simActions = {
	unlock: _('Introducir PIN'),
	unblock: _('Desbloquear con PUK'),
	change: _('Cambiar PIN'),
	enable: _('Activar solicitud de PIN'),
	disable: _('Desactivar solicitud de PIN')
};



function statusValue(status, key, fallback) {
	var match = status.match(new RegExp('^' + key + '=(.*)$', 'm'));
	return match ? match[1] : (fallback || '-');
}

function modeInfo(mode) {
	if (mode === 'wan-primary')
		return 'WAN=10 / SIM=20';
	if (mode === 'wan-as-lan')
		return 'SIM=10 / WAN unido a LAN';
	return 'SIM=10 / WAN=30';
}

function ratInfo(mode) {
	if (mode === '4g')
		return 'Solo 4G/LTE';
	if (mode === '5g')
		return 'Preferencia 5G';
	return 'Automatico';
}

function setText(id, value) {
	var node = document.getElementById(id);
	if (node)
		node.textContent = value || '-';
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(fs.exec_direct('/usr/bin/p2modemctl', [ 'status' ], 'text'), ''),
			uci.load('p2modem')
		]);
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
				if (['ok', 'already-ready'].includes(response.result)) {
					ui.hideModal();
					this.refreshSimTelemetry?.();
					ui.addNotification(null, E('p', usesPuk || action === 'unlock'
						? _('La SIM ya está desbloqueada. Pulsa Conectar SIM en el resumen.')
						: _('Operación de SIM completada.')));
				} else {
					if (response.result === 'busy')
						button.disabled = false;
					feedback.textContent = {
						busy: _('El puerto está ocupado y no se envió el código. Puedes volver a introducirlo.'),
						state: _('El estado de la SIM cambió. Cierra el diálogo y revisa el estado.'),
						pending: _('El módem aceptó el comando y todavía no confirma el desbloqueo. Cierra el diálogo para actualizar el estado.'),
						rejected: _('El módem rechazó el código. Confirma los datos con tu operador antes de volver a intentarlo.'),
						invalid: _('Formato de PIN o PUK inválido.')
					}[response.result] || _('El módem no confirmó la operación. Revisa el estado antes de intentar otra vez.');
				}
			} catch (error) {
				feedback.textContent = _('Se perdió la respuesta. Revisa el estado de la SIM antes de intentar otra vez.');
			} finally {
				cancel.disabled = false;
			}
		} }, _('Confirmar'));
		const cancel = E('button', { 'class': 'btn', click: () => {
			ui.hideModal();
			this.refreshSimTelemetry?.();
		} }, _('Cerrar'));
		const fields = [E('p', {}, E('label', {}, [usesPuk ? _('PUK') : _('PIN actual'), ' ', pin]))];
		if (needsNewPin) {
			fields.push(E('p', {}, E('label', {}, [_('Nuevo PIN'), ' ', newPin])));
			fields.push(E('p', {}, E('label', {}, [_('Confirmar nuevo PIN'), ' ', confirmPin])));
		}
		if (usesPuk)
			fields.push(E('p', {}, _('Elige un PIN nuevo de 4 a 8 cifras y repítelo. Podrás desactivar la solicitud de PIN desde esta pantalla cuando la SIM esté lista.')));
		if (action === 'unlock')
			fields.push(E('p', {}, _('Si desconoces el PIN, consulta al operador. La opción de PUK aparece cuando la SIM solicita el PUK.')));
		fields.push(E('p', {}, _('Un código incorrecto consume un intento de la SIM.')));
		fields.push(feedback, E('div', { 'class': 'right' }, [cancel, ' ', button]));
		ui.showModal(simActions[action], fields);
	},
	showConnectDialog: function(savedApn) {
		const apn = E('input', {
			type: 'text', value: savedApn || '', maxlength: 100,
			placeholder: _('Automático'), autocapitalize: 'none', spellcheck: 'false'
		});
		const feedback = E('p', { role: 'status' });
		const connect = E('button', { 'class': 'btn cbi-button-positive', click: async () => {
			const value = apn.value.trim();
			if (value && !/^[a-zA-Z0-9._-]{1,100}$/.test(value)) {
				feedback.textContent = _('Introduce un APN válido.');
				return;
			}
			connect.disabled = cancel.disabled = true;
			feedback.textContent = _('Iniciando la conexión móvil…');
			try {
				const result = await fs.exec('/usr/bin/p2modemctl', value ? ['connect-ui', value] : ['connect-ui']);
				if (result.code !== 0) {
					feedback.textContent = result.code === 2
						? _('El módem no tiene un APN disponible. Escribe el APN de tu operador y pulsa Conectar.')
						: (result.stdout || result.stderr || _('No se pudo iniciar la conexión.'));
					return;
				}
				ui.hideModal();
				this.refreshSimTelemetry?.();
				ui.addNotification(null, E('p', _('Conexión solicitada. El resumen mostrará el estado de la interfaz móvil.')));
			} catch (error) {
				feedback.textContent = _('No se recibió el resultado. Cierra el diálogo y revisa el estado de la conexión.');
			} finally {
				connect.disabled = cancel.disabled = false;
			}
		} }, _('Conectar'));
		const cancel = E('button', { 'class': 'btn', click: ui.hideModal }, _('Cerrar'));
		ui.showModal(_('Conectar SIM'), [
			E('p', {}, E('label', {}, [_('APN'), ' ', apn])),
			E('p', {}, _('Deja el campo vacío para usar el perfil disponible. Si indicas un APN, se guardará al iniciar la conexión.')),
			feedback, E('div', { 'class': 'right' }, [cancel, ' ', connect])
		]);
	},
	renderTelemetry: function() {
		const fields = [
			['sim', _('Estado de la SIM')],
			['pin_lock', _('Solicitud de PIN')],
			['retries', _('Intentos restantes (si el módem los informa)')],
			['network', _('Tecnología y red')],
			['apn', _('APN configurado')],
			['connection', _('Conexión móvil')]
		];
		const values = {};
		const rows = fields.map(([key, label]) => {
			values[key] = E('div', { 'class': 'td', style: 'white-space: pre-wrap; overflow-wrap: anywhere' }, '—');
			return E('div', { 'class': 'tr' }, [E('div', { 'class': 'td' }, label), values[key]]);
		});
		const actions = E('div', { 'class': 'cbi-page-actions' });
		const updated = E('p', { role: 'status' }, _('Consultando el módem…'));
		let lastUpdate = '';
		let simState = '';
		let details = {};
		let detailsAt = 0;
		let refreshing = false;
		let savedApn = '';
		const connect = E('button', {
			'class': 'btn cbi-button-positive', click: () => this.showConnectDialog(savedApn)
		}, _('Conectar SIM'));
		const refresh = async (force = false) => {
			if (refreshing || !updated.isConnected || updated.closest('#p2modem-stats')?.style.display === 'none' ||
			    document.body.classList.contains('modal-overlay-active'))
				return;
			refreshing = true;
			try {
				const data = await readTelemetry('');
				if (data.busy) {
					updated.textContent = lastUpdate + ' · ' + _('Módem ocupado');
					return;
				}
				if (!data.sim)
					throw new Error();
				if (data.sim !== simState || force) {
					simState = data.sim;
					details = {};
					detailsAt = 0;
				}
				savedApn = data.apn || '';
				const states = { READY: _('Lista'), 'SIM PIN': _('Requiere PIN'), 'SIM PUK': _('Requiere PUK'), unavailable: _('Sin respuesta'), absent: _('Sin SIM') };
				const render = () => {
					const retries = Array.from((details.retries || '').matchAll(/"(SIM PIN|SIM PUK)"\s*,\s*(\d+)/g),
						(match) => match[1] + ': ' + match[2]).join(' · ');
					const format = {
						retries,
						sim: states[data.sim] || data.sim,
						pin_lock: { '0': _('Desactivada'), '1': _('Activada') }[details.pin_lock],
						apn: savedApn || _('Automático'),
						network: details.network,
						connection: { true: _('Conectada'), false: _('Desconectada') }[data.connection]
					};
					fields.forEach(([key]) => {
						values[key].textContent = (key in format ? format[key] : data[key]) || '—';
					});
					const available = {
						'SIM PIN': ['unlock'], 'SIM PUK': ['unblock'],
						READY: ['change'].concat(details.pin_lock === '1' ? ['disable'] : details.pin_lock === '0' ? ['enable'] : [])
					}[data.sim] || [];
					const key = available.join(',');
					if (actions.dataset.available !== key) {
						actions.dataset.available = key;
						actions.replaceChildren(...(data.sim === 'READY' ? [connect] : []), ...available.map(action => E('button', {
							'class': 'btn cbi-button', click: () => this.showSimDialog(action)
						}, simActions[action])));
					}
					lastUpdate = _('Última lectura a las %s').format(new Date().toLocaleTimeString());
					updated.textContent = lastUpdate;
				};
				render();
				if (['READY', 'SIM PIN', 'SIM PUK'].includes(simState) && Date.now() - detailsAt > 45000 &&
				    !document.body.classList.contains('modal-overlay-active')) {
					const extra = await readTelemetry(simState);
					if (extra && !extra.busy) {
						details = extra;
						detailsAt = Date.now();
						render();
					}
				}
			} catch (error) {
				updated.textContent = (lastUpdate ? lastUpdate + ' · ' : '') + _('Lectura no disponible');
			} finally {
				refreshing = false;
			}
		};
		this.refreshSimTelemetry = () => refresh(true);
		poll.add(refresh, 8);
		return E('section', { 'class': 'cbi-section' }, [
			E('h3', {}, _('Conexión móvil y SIM')), updated,
			E('div', { 'class': 'table' }, rows), actions
		]);
	},
	queueApplyMode: function(mode) {
		return mode ? fs.exec_direct('/usr/bin/p2modemctl', [ 'apply-mode', mode ], 'text') : Promise.resolve();
	},

	readSelectedMode: function(name, fallback) {
		var el = document.querySelector('select[id*="' + name + '"]');
		return el ? el.value : fallback;
	},

	handleSave: function() {
		var tasks = [];

		document.getElementById('maincontent').querySelectorAll('.cbi-map').forEach(function(map) {
			tasks.push(dom.callClassMethod(map, 'save'));
		});

		return Promise.all(tasks);
	},

	handleSaveApply: function(ev, mode) {
		var wanMode = this.readSelectedMode('wan_mode', 'sim-primary');
		var ratMode = this.readSelectedMode('rat_pref', 'auto');

		return this.handleSave(ev).then(L.bind(function() {
			return Promise.all([
				this.queueApplyMode(wanMode),
				this.queueApplyMode(ratMode)
			]);
		}, this)).then(function() {
			return ui.changes.apply(mode === '0');
		});
	},

	showAction: function(action) {
		return fs.exec_direct('/usr/bin/p2modemctl', [ action ], 'text').then(function(res) {
			ui.showModal(_('P2 Modem: %s').format(action), [
				E('pre', { 'style': 'white-space: pre-wrap' }, [ res || _('No output') ]),
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ])
				])
			]);
		}).catch(function(err) {
			ui.addNotification(null, E('p', err.message || err));
		});
	},


	parseSms: function(output) {
		var messages = [];
		var current = null;

		(output || '').replace(/\r/g, '').split('\n').forEach(function(line) {
			var match = line.match(/^\+CMGL:\s*(\d+),"([^"]*)","([^"]*)".*,"([^"]*)"\s*$/);

			if (match) {
				if (current)
					messages.push(current);
				current = {
					index: match[1],
					status: match[2],
					sender: match[3],
					date: match[4],
					body: []
				};
			}
			else if (current && line && line !== 'OK' && !/^AT\+CMGL/.test(line)) {
				current.body.push(line);
			}
		});

		if (current)
			messages.push(current);

		return messages;
	},


	deleteSms: function(message) {
		ui.showModal(_('Borrar SMS'), [
			E('p', {}, [ _('Se borrara el SMS %s de %s. Esta accion no se puede deshacer.').format(message.index, message.sender || _('Unknown')) ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]),
				' ',
				E('button', {
					'class': 'btn cbi-button-negative',
					'click': L.bind(function() {
						ui.hideModal();
						return fs.exec_direct('/usr/bin/p2modemctl', [ 'sms-delete', message.index ], 'text').then(L.bind(function() {
							this.refreshSms();
						}, this));
					}, this)
				}, [ _('Borrar') ])
			])
		]);
	},

	showSms: function(message) {
		ui.showModal(_('SMS de %s').format(message.sender || _('Unknown')), [
			E('dl', { 'class': 'cbi-value-field' }, [
				E('dt', {}, [ _('Estado') ]), E('dd', {}, [ message.status || '-' ]),
				E('dt', {}, [ _('Fecha') ]), E('dd', {}, [ message.date || '-' ])
			]),
			E('pre', { 'style': 'white-space:pre-wrap;max-height:24rem;overflow:auto' },
				[ message.body.join('\n') || _('Empty message') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Close') ])
			])
		]);
	},

	refreshSms: function() {
		var output = document.getElementById('p2modem-sms-output');

		if (output)
			output.textContent = _('Leyendo SMS de la SIM...');

		return fs.exec_direct('/usr/bin/p2modemctl', [ 'sms-cache' ], 'text').then(L.bind(function(res) {
			var messages = this.parseSms(res || '');
			var rows;

			if (!messages.length) {
				output.textContent = _('Bandeja vacia o sincronizandose. El servicio comprueba la SIM cada 30 segundos.');
				return;
			}

			rows = messages.map(L.bind(function(message) {
				return E('tr', {}, [
					E('td', {}, [ message.index ]),
					E('td', {}, [ message.status || '-' ]),
					E('td', {}, [ message.sender || '-' ]),
					E('td', {}, [ message.date || '-' ]),
					E('td', {}, [ (message.body.join(' ') || '-').slice(0, 72) ]),
					E('td', {}, [
						E('button', {
							'class': 'btn cbi-button',
							'click': L.bind(this.showSms, this, message)
						}, [ _('Leer') ]),
						' ',
						E('button', {
							'class': 'btn cbi-button-negative',
							'click': L.bind(this.deleteSms, this, message)
						}, [ _('Borrar') ])
					])
				]);
			}, this));

			dom.content(output, E('table', { 'class': 'table cbi-section-table' }, [
				E('thead', {}, [
					E('tr', { 'class': 'tr table-titles' }, [
						E('th', { 'class': 'th' }, [ '#' ]),
						E('th', { 'class': 'th' }, [ _('Estado') ]),
						E('th', { 'class': 'th' }, [ _('Remitente') ]),
						E('th', { 'class': 'th' }, [ _('Fecha') ]),
						E('th', { 'class': 'th' }, [ _('Vista previa') ]),
						E('th', { 'class': 'th' }, [ '' ])
					])
				]),
				E('tbody', {}, rows)
			]));
		}, this)).catch(function(err) {
			if (output)
				output.textContent = err.message || String(err);
		});
	},

	updateAdvancedStats: function(output) {
		var operator = output.match(/\+COPS:\s*\d+,\d+,"([^"]+)"/);
		var technology = output.match(/\+QNWINFO:\s*"([^"]+)"/);
		var address = output.match(/\+CGPADDR:\s*1,"([^"]+)"/);

		if (operator)
			setText('p2modem-stat-operator', operator[1]);
		if (technology)
			setText('p2modem-stat-technology', technology[1]);
		if (address)
			setText('p2modem-stat-ip', address[1]);
	},

	refreshDetails: function() {
		var output = document.getElementById('p2modem-raw-output');

		if (output)
			output.textContent = _('Consultando modem...');

		return fs.exec_direct('/usr/bin/p2modemctl', [ 'details' ], 'text').then(L.bind(function(res) {
			if (output)
				output.textContent = res || _('No output');
			this.updateAdvancedStats(res || '');
		}, this)).catch(function(err) {
			if (output)
				output.textContent = err.message || String(err);
		});
	},

	render: function(data) {
		var status = data[0] || '';
		var currentMode = uci.get('p2modem', 'main', 'wan_mode') || 'sim-primary';
		var currentRat = uci.get('p2modem', 'main', 'rat_pref') || 'auto';
		var wwanUp = /"up":\s*true/.test(status) ? _('Conectada') : _('Desconectada');
		var m = new form.Map('p2modem', _('P2 Modem'),
			_('Gestión del módem interno por PCIe.'));
		var s = m.section(form.NamedSection, 'main', 'main', _('Configuracion'));
		var o;

		s.addremove = false;
		o = s.option(form.Flag, 'enabled', _('Activado en arranque')); o.default = '1';
		o = s.option(form.Value, 'apn', _('APN')); o.placeholder = _('Detect from modem profile'); o.rmempty = true;
		o = s.option(form.ListValue, 'pdp_type', _('Tipo PDP')); o.value('IP', _('IPv4')); o.value('IPV4V6', _('IPv4/IPv6')); o.default = 'IP';
		o = s.option(form.Value, 'at_port', _('Puerto AT')); o.placeholder = '/dev/stty_nr31';
		o = s.option(form.Value, 'data_if', _('Interfaz de datos')); o.placeholder = 'pcie0';
		o = s.option(form.Value, 'dummy_if', _('Interfaz dummy')); o.placeholder = 'sipa_dummy0';
		o = s.option(form.Value, 'wwan_iface', _('Interfaz OpenWrt')); o.placeholder = 'wwan';
		o = s.option(form.ListValue, 'wan_mode', _('Modo WAN'));
		o.value('sim-primary', _('SIM principal, WAN secundaria'));
		o.value('wan-primary', _('WAN principal, SIM secundaria'));
		o.value('wan-as-lan', _('SIM principal, WAN como LAN'));
		o.default = 'sim-primary';
		o = s.option(form.DummyValue, '_metric_info', _('Prioridad efectiva'));
		o.cfgvalue = function() { return modeInfo(currentMode); };
		o = s.option(form.ListValue, 'rat_pref', _('Modo radio'));
		o.value('auto', _('Automatico'));
		o.value('4g', _('Solo 4G'));
		o.value('5g', _('Preferir 5G'));
		o.default = 'auto';
		o = s.option(form.DummyValue, '_rat_info', _('Radio efectiva'));
		o.cfgvalue = function() { return ratInfo(currentRat); };

		return m.render().then(L.bind(function(configForm) {
			var stats = E('div', { 'id': 'p2modem-stats' }, [
				E('h2', {}, [ _('Resumen') ]),
				this.renderTelemetry(),
				E('dl', { 'class': 'cbi-value-field' }, [
					E('dt', {}, [ _('Router') ]), E('dd', {}, [ 'Cudy P2 v1' ]),
					E('dt', {}, [ _('PCIe datos') ]), E('dd', {}, [ statusValue(status, 'pcie_data') ]),
					E('dt', {}, [ _('Puerto AT') ]), E('dd', {}, [ statusValue(status, 'at_port') ]),
					E('dt', {}, [ _('WWAN') ]), E('dd', {}, [ wwanUp ]),
					E('dt', {}, [ _('Operador') ]), E('dd', { 'id': 'p2modem-stat-operator' }, [ '-' ]),
					E('dt', {}, [ _('Tecnologia') ]), E('dd', { 'id': 'p2modem-stat-technology' }, [ '-' ]),
					E('dt', {}, [ _('IP WWAN') ]), E('dd', { 'id': 'p2modem-stat-ip' }, [ '-' ]),
					E('dt', {}, [ _('Numero SIM') ]), E('dd', {}, [ statusValue(status, 'sim_number') ])
				]),
				E('h3', {}, [ _('Temperaturas') ]),
				E('dl', { 'class': 'cbi-value-field' }, [
					E('dt', {}, [ _('CPU') ]), E('dd', {}, [ statusValue(status, 'cpu') ]),
					E('dt', {}, [ _('WiFi 2.4 GHz') ]), E('dd', {}, [ statusValue(status, 'wifi_2g') ]),
					E('dt', {}, [ _('WiFi 5 GHz') ]), E('dd', {}, [ statusValue(status, 'wifi_5g') ])
				]),
				E('p', { 'class': 'cbi-value-description' }, [
					_('Pulsa Refresh status en Raw status para consultar operador, tecnologia, IP y diagnostico AT.')
				])
			]);

			var config = E('div', { 'id': 'p2modem-config', 'style': 'display:none' }, [
				configForm,
				E('div', { 'class': 'cbi-page-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action important',
						'click': ui.createHandlerFn(this, 'showAction', 'connect')
					}, [ _('Connect SIM') ]),
					' ',
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'click': ui.createHandlerFn(this, 'showAction', 'disconnect')
					}, [ _('Disconnect SIM') ])
				])
			]);

			var raw = E('div', { 'id': 'p2modem-raw', 'style': 'display:none' }, [
				E('p', {}, [
					E('button', {
						'class': 'btn cbi-button',
						'click': ui.createHandlerFn(this, 'refreshDetails')
					}, [ _('Refresh status') ])
				]),
				E('details', { 'open': 'open', 'class': 'cbi-section' }, [
					E('summary', { 'style': 'cursor:pointer;font-weight:bold' }, [ _('Current status') ]),
					E('pre', {
						'id': 'p2modem-raw-output',
						'style': 'white-space:pre-wrap;max-height:30rem;overflow:auto;margin-top:0.75rem'
					}, [ status || _('No status available') ])
				])
			]);


			var sms = E('div', { 'id': 'p2modem-sms', 'style': 'display:none' }, [
				E('p', { 'class': 'cbi-value-description' }, [
					_('La bandeja se sincroniza en RAM cada 30 segundos. La SIM solo se lee completa cuando cambia el numero de mensajes.')
				]),
				E('p', {}, [
					E('button', {
						'class': 'btn cbi-button',
						'click': ui.createHandlerFn(this, 'refreshSms')
					}, [ _('Actualizar bandeja') ])
				]),
				E('div', { 'id': 'p2modem-sms-output' }, [
					_('Pulsa Actualizar SMS para consultar los mensajes almacenados en la SIM.')
				])
			]);

			var panels = {
				stats: stats,
				config: config,
				raw: raw,
				sms: sms
			};

			var smsTimer = null;
			var self = this;

			function selectTab(name) {
				Object.keys(panels).forEach(function(key) {
					panels[key].style.display = key === name ? '' : 'none';
					var button = document.getElementById('p2modem-tab-' + key);
					if (button)
						button.classList.toggle('cbi-button-positive', key === name);
				});
				if (smsTimer) {
					window.clearInterval(smsTimer);
					smsTimer = null;
				}
				if (name === 'sms') {
					self.refreshSms();
					smsTimer = window.setInterval(L.bind(self.refreshSms, self), 10000);
				}
			}

			var tabs = E('div', { 'class': 'cbi-page-actions', 'style': 'margin-bottom:1rem' }, [
				E('button', { 'id': 'p2modem-tab-stats', 'class': 'btn cbi-button cbi-button-positive', 'click': function() { selectTab('stats'); } }, [ _('Stats') ]),
				' ',
				E('button', { 'id': 'p2modem-tab-config', 'class': 'btn cbi-button', 'click': function() { selectTab('config'); } }, [ _('Configuracion') ]),
				' ',
				E('button', { 'id': 'p2modem-tab-raw', 'class': 'btn cbi-button', 'click': function() { selectTab('raw'); } }, [ _('Raw status') ]),
				' ',
				E('button', { 'id': 'p2modem-tab-sms', 'class': 'btn cbi-button', 'click': function() { selectTab('sms'); } }, [ _('SMS') ])
			]);

			return E([], [ tabs, stats, config, raw, sms ]);
		}, this));
	}
});
