
// Generates web/demo-overview.json: 100% synthetic telemetry for UNIFI_DEMO_MODE=1.
// Site names are fictional, WAN IPs are RFC 5737 documentation ranges (203.0.113.0/24, 198.51.100.0/24),
// device LAN IPs are private ranges, MACs use the documentation prefix 00:00:5E:00:53:xx.
const fs = require('fs');
let seed = 20261227;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
let macN = 1;
const mac = () => '00005E0053' + hex2(macN++);
const iso = (daysAgo, h) => new Date(Date.UTC(2026, 11, 27 - daysAgo, h, Math.floor(rnd() * 60), Math.floor(rnd() * 60))).toISOString().replace(/\.\d{3}Z$/, 'Z');

const names = ['Harbor Point Clinic', 'Maple Street Office', 'Lakeside Library', 'Cedar Ridge School', 'Northgate Warehouse', 'Summit View Dental', 'Riverbend Cafe', 'Oak Hollow Farm', 'Pinecrest Studio', 'Westfield Gym', 'Bluebird Bakery', 'Stonebridge Inn', 'Fairview Pharmacy', 'Hilltop Community Center', 'Demo Home Lab', 'Silver Lake Marina', 'Redwood Coworking', 'Juniper Vet Clinic', 'Copper Kettle Bistro', 'Willow Park HOA', 'Granite Peak Lodge', 'Meadowlark Daycare'];
const isps = ['Example Fiber', 'Sample Broadband', 'Demo Cable Co.', 'Placeholder Telecom'];
const consoles = [['UDM Pro', 'UDMPRO'], ['UDR7', 'UDR7'], ['UX', 'UX'], ['UXMAX', 'UXMAX'], ['UCG Ultra', 'UCGULTRA'], ['Cloud Gateway Max', 'UCGMAX']];
const apModels = [['U6+', 'UAPL6'], ['U7 Lite', 'U7LT'], ['U7 Pro', 'U7PRO'], ['AC IW', 'UAIW'], ['AC Mesh', 'UAMESH']];
const swModels = [['USW Lite 8 PoE', 'USL8LP'], ['USW Pro Max 24', 'USPM24'], ['USW Flex', 'USWFLEX']];

const hosts = [], sites = [], devices = [];
names.forEach((name, i) => {
  const hostId = 'DEMOHOST' + String(i + 1).padStart(4, '0');
  const [hwName, hwShort] = i === 14 ? ['UDR7', 'UDR7'] : pick(consoles);
  const wanIp = (i % 3 === 0 ? '203.0.113.' : '203.0.113.') + (10 + i);
  const isp = pick(isps);
  const isProtectHome = i === 14;
  hosts.push({
    id: hostId, type: 'console', ipAddress: wanIp, owner: true,
    reportedState: { name, hostname: hwShort, version: '5.0.12', hardware: { name: 'UniFi ' + hwName, shortname: hwShort }, controllers: [{ name: 'network', isInstalled: true }] }
  });
  const devs = [];
  const total = 4 + Math.floor(rnd() * 9);
  let offline = 0, updates = 0;
  const mk = (dname, model, short, line, idx) => {
    const isOff = idx > 0 && rnd() < 0.09;
    const upd = !isOff && rnd() < 0.05;
    if (isOff) offline++;
    if (upd) updates++;
    return {
      id: mac(), mac: '', name: dname, model, shortname: short, ip: '192.168.' + (10 + (i % 40)) + '.' + (2 + idx),
      productLine: line, status: isOff ? 'offline' : 'online', version: upd ? '6.7.31' : '6.7.35',
      firmwareStatus: upd ? 'updateAvailable' : 'upToDate', updateAvailable: upd ? '6.7.35' : '',
      isConsole: idx === 0, isManaged: true,
      startupTime: isOff ? null : iso(Math.floor(rnd() * 20), Math.floor(rnd() * 24)),
      adoptionTime: iso(60 + Math.floor(rnd() * 300), 14), note: ''
    };
  };
  const gw = mk(name, hwName, hwShort, 'network', 0); gw.mac = gw.id; gw.ip = '192.168.' + (10 + (i % 40)) + '.1'; devs.push(gw);
  for (let k = 1; k < total; k++) {
    const r = rnd();
    let d;
    if (isProtectHome && k <= 6) {
      const pn = ['Front Door Camera', 'Driveway Camera', 'Garage Camera', 'Demo Siren', 'Demo Alarm Keypad', 'Demo SuperLink Gateway'][k - 1];
      d = mk(pn, k <= 3 ? 'G5 Bullet' : 'Protect Device', 'PROTECT', 'protect', k);
    } else if (isProtectHome && k <= 8) {
      d = mk(k === 7 ? 'Demo Access Hub' : 'Demo Reader', k === 7 ? 'Access Hub' : 'G3 Reader', 'ACCESS', 'access', k);
    } else if (r < 0.65) { const [m, s] = pick(apModels); d = mk('AP ' + k, m, s, 'network', k); }
    else { const [m, s] = pick(swModels); d = mk('Switch ' + k, m, s, 'network', k); }
    d.mac = d.id;
    devs.push(d);
  }
  devices.push({ hostId, hostName: name, devices: devs });
  const wanUp = rnd() < 0.15 ? Math.round((96 + rnd() * 3.8) * 10) / 10 : 100;
  const clients = Math.floor(rnd() * 60);
  sites.push({
    siteId: 'demosite' + (i + 1), hostId,
    meta: { desc: 'Default', name: 'default', timezone: 'America/New_York' },
    statistics: {
      counts: { totalDevice: devs.length, offlineDevice: offline, pendingUpdateDevice: updates, wifiClient: Math.ceil(clients * 0.7), wiredClient: Math.floor(clients * 0.3) },
      ispInfo: { name: isp },
      percentages: { wanUptime: wanUp },
      wans: { WAN: { externalIp: wanIp, wanUptime: wanUp, ispInfo: { name: isp } } }
    }
  });
});

const home = 'Demo Home Lab';
const cam = (n, type, state) => ({ id: 'democam' + n, modelKey: 'camera', state, name: n, type, mac: mac(), isMicEnabled: true });
const overview = {
  runtime: { language: 'Blood', version: '0.0.25', consoleTitle: 'UNIFI COMMAND', port: 8788, binaryBytes: 0, pollMs: 1, lastPollEpoch: Math.floor(Date.now() / 1000), cacheAgeSec: 0, requests: 0, pid: 0, readOnly: true, outboundTls: 'curl', siteManagerOk: true, protectConfigured: true, protectOk: true, accessConfigured: false, accessOk: false, demoMode: true },
  hosts: { data: hosts },
  sites: { data: sites },
  devices: { data: devices },
  protect: {
    configured: true,
    meta: { applicationVersion: '7.4.0' },
    cameras: [cam('Front Door Camera', 'G4 Doorbell Pro', 'CONNECTED'), cam('Driveway Camera', 'G5 Bullet', 'CONNECTED'), cam('Garage Camera', 'G5 Turret', 'DISCONNECTED')],
    sensors: [{ id: 'demosensor1', modelKey: 'sensor', state: 'CONNECTED', name: 'Garage Door Sensor', type: 'Protect Sensor', mac: mac(), isOpened: false, batteryStatus: { percentage: 91, isLow: false }, stats: { temperature: { value: 21.4 } } }],
    sirens: [{ id: 'demosiren1', modelKey: 'siren', state: 'CONNECTED', name: 'Demo Siren', type: 'Siren', mac: mac(), sirenStatus: { isActive: false } }],
    chimes: [{ id: 'demochime1', modelKey: 'chime', state: 'CONNECTED', name: 'Demo WiFi Chime', type: 'Chime', mac: mac() }],
    nvrs: { id: 'demonvr1', modelKey: 'nvr', name: home, type: 'UDR7', mac: mac() }
  },
  access: { connectorStatus: 'lan_required', doors: [], note: 'Demo data: Access hubs and readers shown from the synthetic Site Manager feed.' }
};
// pad protect home with keypad entries via site manager devices already included
const out = JSON.stringify(overview, null, 1);
fs.writeFileSync(require('path').join(__dirname, 'web', 'demo-overview.json'), out);
const all = out;
console.log('bytes', out.length, 'sites', sites.length, 'devices', devices.reduce((a, g) => a + g.devices.length, 0));
console.log('macs', (all.match(/"mac": ?"[^"]*"/g) || []).filter((m) => !/00005E0053|""/.test(m)).length, 'bad mac');
