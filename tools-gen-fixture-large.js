'use strict';

// Writes fixtures/demo-large.json: a 51-site fleet for checking the UI at scale.
// Every name, hostname, ISP, IP, and MAC here is invented. WAN IPs are RFC 5737
// documentation ranges, LAN and tailnet IPs are private / CGNAT ranges, and MACs
// are locally administered (the 00:00:5E:00:53:xx block only holds 256).

const fs = require('fs');
const path = require('path');
const { buildTopology } = require('./collector/topology');
const { metricOrUnavailable } = require('./collector/unavailable');

const outPath = path.join(__dirname, 'fixtures', 'demo-large.json');
const DEVICE_TOTAL = 421;

let seed = 20261229;
function rnd() {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
const pick = (list) => list[Math.floor(rnd() * list.length)];
const between = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

let macN = 0;
function mac() {
  macN += 1;
  return '02005E' + macN.toString(16).toUpperCase().padStart(6, '0');
}

const SITE_NAMES = [
  'Brindlewick Dental', 'Thornmere Library', 'Quillfern Studio', 'Marrowgate Depot',
  'Ambervane Clinic', 'Cobblemoor Inn', 'Duskhollow Farm', 'Fenwhistle School',
  'Glimmerby Bakery', 'Hazelquay Marina', 'Ironbloom Gym', 'Juniperlatch Vet',
  'Kestrelmoss Lodge', 'Larkspindle Cafe', 'Mosswyn Home Lab', 'Nettlecrown Pharmacy',
  'Oakenshade Cowork', 'Pebblewright Office', 'Quartzfen Warehouse', 'Rooksby Bistro',
  'Saltmarrow Hall', 'Tanglebrook HOA', 'Umberfield Daycare', 'Vellichor Books',
  'Wrenhaven Annex', 'Yarrowpeak Lodge', 'Zephyrloom Loft',
  'ashgrove-edge-01', 'bramblecove-gw', 'cindervale-udm', 'dewfall-rack-02',
  'emberwick-core', 'fernhollow-gw', 'galeholm-edge', 'harrowmint-udr',
  'inkwell-annex-gw', 'jadethorn-core-01', 'kitefen-gw', 'lanternby-edge',
  'mistralcove-udm', 'nimbusford-gw', 'otterglen-core', 'plumvale-edge-03',
  'quietstone-gw', 'rushlight-udr', 'sorrelgate-edge', 'thimblewood-gw',
  'underhill-lamp-01', 'violetmere-core', 'willowcrank-gw', 'yewbarrow-edge',
];
const PROTECT_HOME = SITE_NAMES.indexOf('Mosswyn Home Lab');

const SITE_DESCS = ['North Wing', 'Back Office', 'Loading Bay', 'Upper Floor', 'Guest Network', 'Workshop', 'Front Desk'];
const ISPS = ['Quillwave Fiber', 'Lumenfold Broadband', 'Tidecrest Cable', 'Pinwheel Wireless', 'Hollowreed Telecom', 'Sample Broadband'];
const CONSOLES = [['UDM Pro', 'UDMPRO'], ['UDR7', 'UDR7'], ['UX', 'UX'], ['UXMAX', 'UXMAX'], ['UCG Ultra', 'UCGULTRA'], ['Cloud Gateway Max', 'UCGMAX']];
const AP_MODELS = [['U6+', 'UAPL6'], ['U7 Lite', 'U7LT'], ['U7 Pro', 'U7PRO'], ['AC IW', 'UAIW'], ['AC Mesh', 'UAMESH']];
const SWITCH_MODELS = [['USW Lite 8 PoE', 'USL8LP'], ['USW Pro Max 24', 'USPM24'], ['USW Flex', 'USWFLEX']];

const HOME_GEAR = [
  { name: 'Porch Camera', model: 'G4 Doorbell Pro', short: 'PROTECT', line: 'protect' },
  { name: 'Driveway Camera', model: 'G5 Bullet', short: 'PROTECT', line: 'protect' },
  { name: 'Shed Camera', model: 'G5 Turret', short: 'PROTECT', line: 'protect', offline: true },
  { name: 'Hallway Siren', model: 'Siren', short: 'PROTECT', line: 'protect' },
  { name: 'Entry Keypad', model: 'Alarm Keypad', short: 'PROTECT', line: 'protect' },
  { name: 'SuperLink Bridge', model: 'SuperLink Gateway', short: 'PROTECT', line: 'protect' },
  { name: 'Side Door Hub', model: 'Access Hub', short: 'ACCESS', line: 'access' },
  { name: 'Side Door Reader', model: 'G3 Reader', short: 'ACCESS', line: 'access' },
];

function deviceSlots() {
  const slots = SITE_NAMES.map((_, i) => (i === PROTECT_HOME ? HOME_GEAR.length + 3 : between(2, 6)));
  let remaining = DEVICE_TOTAL - SITE_NAMES.length - slots.reduce((a, n) => a + n, 0);
  while (remaining > 0) {
    const i = between(0, slots.length - 1);
    if (slots[i] >= 18) continue;
    slots[i] += 1;
    remaining -= 1;
  }
  return slots;
}

function buildFleet(now) {
  const isoAgo = (minDays, maxDays) => new Date(now - between(minDays * 86400, maxDays * 86400) * 1000)
    .toISOString().replace(/\.\d{3}Z$/, 'Z');
  const hosts = [];
  const sites = [];
  const groups = [];
  const slots = deviceSlots();

  SITE_NAMES.forEach((name, i) => {
    const hostId = 'LARGEHOST' + String(i + 1).padStart(4, '0');
    const isHome = i === PROTECT_HOME;
    const [hwName, hwShort] = isHome ? ['UDR7', 'UDR7'] : pick(CONSOLES);
    const wanIp = i < 34 ? '203.0.113.' + (10 + i) : '198.51.100.' + (10 + i - 34);
    const subnet = '10.' + (20 + i) + '.0.';
    const isp = pick(ISPS);
    const devices = [];

    const addDevice = (gear, idx) => {
      const isConsole = idx === 0;
      const offline = gear.offline === true || (!isConsole && !isHome && rnd() < 0.05);
      const update = !offline && rnd() < 0.06;
      const id = mac();
      devices.push({
        id, mac: id, name: gear.name, model: gear.model, shortname: gear.short,
        ip: subnet + (idx + 1), productLine: gear.line,
        status: offline ? 'offline' : 'online',
        version: update ? '6.7.31' : '6.7.35',
        firmwareStatus: update ? 'updateAvailable' : 'upToDate',
        updateAvailable: update ? '6.7.35' : '',
        isConsole, isManaged: true,
        startupTime: offline ? null : isoAgo(0, 20),
        adoptionTime: isoAgo(60, 360),
        note: '',
      });
    };

    addDevice({ name, model: hwName, short: hwShort, line: 'network' }, 0);
    for (let k = 1; k <= slots[i]; k++) {
      if (isHome && k <= HOME_GEAR.length) {
        addDevice(HOME_GEAR[k - 1], k);
        continue;
      }
      const isAp = rnd() < 0.65;
      const [model, short] = pick(isAp ? AP_MODELS : SWITCH_MODELS);
      addDevice({ name: (isAp ? 'AP ' : 'Switch ') + k, model, short, line: 'network' }, k);
    }

    hosts.push({
      id: hostId, type: 'console', ipAddress: wanIp, owner: true,
      reportedState: {
        name,
        hostname: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        mac: devices[0].mac,
        version: '5.0.12',
        hardware: { name: 'UniFi ' + hwName, shortname: hwShort },
        controllers: (isHome ? ['network', 'protect', 'access'] : ['network']).map((c) => ({ name: c, isInstalled: true })),
      },
    });

    const wanUptime = rnd() < 0.12 ? Math.round((96 + rnd() * 3.8) * 10) / 10 : 100;
    const clients = between(0, 60);
    sites.push({
      siteId: 'largesite' + (i + 1),
      hostId,
      meta: {
        desc: i % 7 === 3 ? SITE_DESCS[Math.floor(i / 7) % SITE_DESCS.length] : 'default',
        name: 'default',
        timezone: 'America/New_York',
      },
      statistics: {
        counts: {
          totalDevice: devices.length,
          offlineDevice: devices.filter((d) => d.status === 'offline').length,
          pendingUpdateDevice: devices.filter((d) => d.updateAvailable).length,
          wifiClient: Math.ceil(clients * 0.7),
          wiredClient: Math.floor(clients * 0.3),
        },
        ispInfo: { name: isp },
        percentages: { wanUptime },
        wans: { WAN: { externalIp: wanIp, wanUptime, ispInfo: { name: isp } } },
      },
    });
    groups.push({ hostId, hostName: name, devices });
  });

  return { hosts, sites, groups };
}

function buildProtect(homeGroup) {
  const byName = new Map(homeGroup.devices.map((d) => [d.name, d]));
  const camera = (id, gearName) => {
    const d = byName.get(gearName);
    return {
      id, modelKey: 'camera', name: d.name, type: d.model, mac: d.mac, isMicEnabled: true,
      state: d.status === 'online' ? 'CONNECTED' : 'DISCONNECTED',
    };
  };
  const sensor = (id, name, battery, celsius) => ({
    id, modelKey: 'sensor', state: 'CONNECTED', name, type: 'Protect Sensor', mac: mac(), isOpened: false,
    batteryStatus: { percentage: battery, isLow: battery < 20 },
    stats: { temperature: { value: celsius } },
  });
  return {
    configured: true,
    meta: { applicationVersion: '7.4.0' },
    cameras: [
      camera('largecam1', 'Porch Camera'),
      camera('largecam2', 'Driveway Camera'),
      camera('largecam3', 'Shed Camera'),
    ],
    sensors: [
      sensor('largesensor1', 'Shed Door Sensor', 91, 21.4),
      sensor('largesensor2', 'Water Heater Leak Sensor', 14, 24.1),
    ],
    sirens: [{ id: 'largesiren1', modelKey: 'siren', state: 'CONNECTED', name: 'Hallway Siren', type: 'Siren', mac: byName.get('Hallway Siren').mac, sirenStatus: { isActive: false } }],
    chimes: [{ id: 'largechime1', modelKey: 'chime', state: 'CONNECTED', name: 'Kitchen Chime', type: 'Chime', mac: mac() }],
    nvrs: { id: 'largenvr1', modelKey: 'nvr', name: homeGroup.hostName, type: 'UDR7', mac: homeGroup.devices[0].mac },
  };
}

// name, os, connection, [cpu, ram, storage, uptimeSec] when the peer reports host metrics
const PEERS = [
  ['pennywhistle-nas', 'linux', 'direct', [23, 51, 68, 1036800]],
  ['moonkettle-mini', 'macOS', 'direct', [11, 44, 37, 259200]],
  ['copperwisp-pi', 'linux', 'direct'],
  ['fogbell-relay', 'linux', 'relay'],
  ['starling-laptop', 'macOS', 'direct'],
  ['gravelpath-desktop', 'windows', 'direct'],
  ['tumbleweed-phone', 'iOS', 'relay'],
  ['hearthglow-tablet', 'iOS', 'offline'],
  ['driftwood-backup', 'linux', 'direct'],
  ['pinecone-sensor-hub', 'linux', 'relay'],
  ['lighthouse-jump', 'linux', 'direct'],
  ['mothwing-laptop', 'windows', 'offline'],
  ['saffron-builder', 'linux', 'direct'],
];

function buildTailnetDevices() {
  return PEERS.map(([name, os, connectionType, m], i) => {
    const [cpu, ram, storage, uptimeSec] = m || [];
    return {
      id: 'large-peer-' + String(i + 1).padStart(2, '0'),
      name,
      hostname: name,
      os,
      addresses: ['100.64.1.' + (10 + i)],
      connectionType,
      online: connectionType !== 'offline',
      rxBytes: between(40_000_000, 1_900_000_000),
      txBytes: between(10_000_000, 900_000_000),
      metrics: {
        cpu: metricOrUnavailable(cpu, 'CPU metrics are not present on this Tailscale peer'),
        ram: metricOrUnavailable(ram, 'RAM metric not present on this Tailscale peer'),
        storage: metricOrUnavailable(storage, 'Storage metric not present on this Tailscale peer'),
        uptimeSec: metricOrUnavailable(uptimeSec, 'Uptime metric not present on this Tailscale peer'),
      },
    };
  });
}

function series(now, points, baseTx, baseRx) {
  const out = [];
  for (let i = points - 1; i >= 0; i--) {
    out.push({
      t: now - i * 15000,
      tx: Math.round(baseTx * (0.65 + rnd() * 0.7)),
      rx: Math.round(baseRx * (0.65 + rnd() * 0.7)),
    });
  }
  return out;
}

function trafficRow(now, id, name, sentTotal, recvTotal, baseTx, baseRx, live) {
  const points = series(now, 24, baseTx, baseRx);
  const last = points[points.length - 1];
  return {
    id, name, sentTotal, recvTotal, series: points,
    bytesPerSecTx: live ? last.tx : 0,
    bytesPerSecRx: live ? last.rx : 0,
    available: true,
  };
}

function buildAgents(now) {
  const ago = (ms) => new Date(now - ms).toISOString();
  const ahead = (ms) => new Date(now + ms).toISOString();
  const agent = (id, name, description, status, lastMs, nextRunAt, durationMs, failureReason, note) => ({
    id, name, description, status,
    updatedAt: ago(lastMs),
    lastRunAt: ago(lastMs),
    nextRunAt,
    durationMs,
    failureReason,
    history: [{ at: ago(lastMs), status, durationMs, note }],
  });
  return {
    source: 'demo',
    available: true,
    configured: true,
    updatedAt: ago(0),
    items: [
      agent('agent-collect', 'Snapshot collector', 'Gathers fleet and tailnet snapshots', 'running', 8000, null, 9400, null, 'Collecting ' + SITE_NAMES.length + ' sites'),
      agent('agent-export', 'Config export', 'Scheduled controller config export', 'scheduled', 3600000, ahead(7200000), 84000, null, 'Exported controller configs'),
      agent('agent-report', 'Weekly report', 'Last run failed health check', 'failed', 7200000, ahead(86400000 * 6), 1600, 'Health check endpoint returned HTTP 503', 'Health check endpoint returned HTTP 503'),
    ],
  };
}

function buildActivity(now, sites, hosts, groups, peers) {
  const event = (n, minutes, kind, severity, title, detail) => ({
    id: 'large-ev-' + n, ts: new Date(now - minutes * 60000).toISOString(), kind, severity, title, detail,
  });
  const hostName = (site) => hosts.find((h) => h.id === site.hostId).reportedState.name;
  const offlinePeer = peers.find((p) => !p.online);
  const dipped = sites.filter((s) => s.statistics.percentages.wanUptime < 100).slice(0, 2);
  const down = groups.filter((g, i) => i !== PROTECT_HOME)
    .flatMap((g) => g.devices.filter((d) => d.status === 'offline').map((d) => ({ site: g.hostName, device: d })))
    .slice(0, 3);
  const rows = [
    [2, 'tailnet', 'crit', offlinePeer.name + ' is now offline', 'Previously direct (online)'],
    [6, 'agent', 'ok', 'Snapshot collector is now running', 'idle → running'],
    ...down.map((x, i) => [11 + i * 9, 'device', 'crit', x.site + ' · ' + x.device.name + ' is now offline', 'online → offline']),
    ...dipped.map((s, i) => [44 + i * 21, 'wan', 'warn', hostName(s) + ' WAN uptime changed', 'WAN uptime moved from 100% to ' + s.statistics.percentages.wanUptime + '%.']),
    [95, 'device', 'crit', 'Shed Camera is now DISCONNECTED', SITE_NAMES[PROTECT_HOME] + ': CONNECTED → DISCONNECTED'],
    [120, 'agent', 'crit', 'Weekly report finished (failed)', 'running → failed: Health check endpoint returned HTTP 503'],
  ];
  return { events: rows.map((r, i) => event(i + 1, ...r)) };
}

function main() {
  const now = Date.now();
  const { hosts, sites, groups } = buildFleet(now);
  const hostsData = { data: hosts };
  const sitesData = { data: sites };
  const devicesData = { data: groups };
  const tailnetDevices = buildTailnetDevices();

  const tailnet = { configured: true, ok: true, available: true, source: 'demo', devices: tailnetDevices };
  const traffic = {
    updatedAt: new Date(now).toISOString(),
    sites: sites.map((site, i) => trafficRow(
      now, site.siteId, groups[i].hostName,
      8_000_000_000 + between(0, 4_000_000_000), 20_000_000_000 + between(0, 9_000_000_000),
      between(40_000, 420_000), between(120_000, 1_400_000), true
    )),
    devices: tailnetDevices.map((d) => trafficRow(
      now, d.id, d.name, d.txBytes, d.rxBytes,
      between(10_000, 160_000), between(30_000, 280_000), d.online
    )),
  };

  const payload = {
    runtime: {
      language: 'Node', version: '0.0.25', consoleTitle: 'UNIFI COMMAND', port: 8787, binaryBytes: 0, pollMs: 1,
      lastPollEpoch: Math.floor(now / 1000), cacheAgeSec: 0, requests: 0, pid: 0, readOnly: true, outboundTls: 'https',
      siteManagerOk: true, protectConfigured: true, protectOk: true, accessConfigured: false, accessOk: false, demoMode: true,
    },
    hosts: hostsData,
    sites: sitesData,
    devices: devicesData,
    protect: buildProtect(groups[PROTECT_HOME]),
    access: { connectorStatus: 'lan_required', doors: [], note: 'Demo data: Access hubs and readers shown from the synthetic Site Manager feed.' },
    topology: buildTopology({ sites: sitesData, hosts: hostsData, devices: devicesData, tailnet, traffic }),
    tailnet,
    traffic,
    agents: buildAgents(now),
    activity: buildActivity(now, sites, hosts, groups, tailnetDevices),
    lmstudio: { configured: false, available: false, reason: 'Local model speed tests are optional and not configured in demo mode.' },
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 1));
  console.log(
    'wrote', outPath, 'bytes', fs.statSync(outPath).size,
    'sites', sites.length, 'hosts', hosts.length,
    'devices', groups.reduce((a, g) => a + g.devices.length, 0),
    'tailnet', tailnetDevices.length
  );
}

main();
