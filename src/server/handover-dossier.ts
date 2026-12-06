import "server-only";
import { HANDOVER_HTML_MARKER_ID, type HandoverEnvelope } from "@/domain/handover";

const script = `
(function () {
  var envelope = JSON.parse(document.getElementById('managr-package').textContent);
  var unlockWrap = document.getElementById('unlock-wrap');
  var unlock = document.getElementById('unlock');
  var pass = document.getElementById('pass');
  var statusMessage = document.getElementById('status');
  var workspace = document.getElementById('workspace');
  var nav = document.getElementById('nav');
  var view = document.getElementById('view');
  var search = document.getElementById('search');
  var sectionLabel = document.getElementById('section-label');
  var sideTitle = document.getElementById('side-title');
  var sideMeta = document.getElementById('side-meta');
  var lock = document.getElementById('lock');
  var state = { data: null, section: 'overview', query: '' };
  var modal = null;
  var modalUrl = null;

  function el(tag, text, cls) {
    var node = document.createElement(tag);
    if (text !== undefined && text !== null && text !== '') node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }
  function b64(value) {
    var binary = atob(value);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  function money(cents) {
    return (Number(cents || 0) / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
  }
  function date(value) {
    if (!value) return '—';
    var parsed = new Date(value + 'T00:00:00Z');
    return isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString('de-DE');
  }
  function size(bytes) {
    var value = Number(bytes || 0);
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return Math.ceil(value / 1024) + ' KB';
    return (value / 1024 / 1024).toFixed(1) + ' MB';
  }
  function status(value) {
    var map = { draft: 'Entwurf', issued: 'gestellt', partial: 'teilbezahlt', paid: 'bezahlt', void: 'storniert', open: 'offen', doing: 'in Arbeit', done: 'erledigt' };
    return map[value] || value || '—';
  }
  function category(value) {
    var map = { corporate: 'Gesellschaft', tax: 'Steuer', invoice: 'Rechnung', employment: 'Beschäftigung', insurance: 'Versicherung', other: 'Sonstiges' };
    return map[value] || value || 'Sonstiges';
  }
  function normalize(value) {
    return String(value || '').toLowerCase();
  }
  function matches(text) {
    if (!state.query) return true;
    return normalize(text).indexOf(state.query) >= 0;
  }
  function card(title, content) {
    var box = el('section', '', 'card');
    if (title) box.appendChild(el('h2', title));
    if (content) box.appendChild(content);
    return box;
  }
  function empty(message) {
    return el('p', message, 'empty');
  }
  function sections(data) {
    var list = [{ id: 'overview', label: 'Übersicht', count: null }];
    if (data.source && data.source.projectName) list.push({ id: 'project', label: 'Projekt', count: null });
    if (data.tasks && data.tasks.length) list.push({ id: 'tasks', label: 'Aufgaben', count: data.tasks.length });
    if (data.invoices && data.invoices.length) list.push({ id: 'invoices', label: 'Rechnungen', count: data.invoices.length });
    if (data.documents && data.documents.length) list.push({ id: 'documents', label: 'Dokumente', count: data.documents.length });
    if (data.notes && data.notes.length) list.push({ id: 'notes', label: 'Notizen', count: data.notes.length });
    if (data.credentials && data.credentials.length) list.push({ id: 'credentials', label: 'Zugänge', count: data.credentials.length });
    return list;
  }
  function renderNav() {
    clear(nav);
    sections(state.data).forEach(function (item) {
      var button = el('button', '', 'nav-item' + (state.section === item.id ? ' active' : ''));
      button.type = 'button';
      button.setAttribute('aria-label', item.label + (item.count !== null ? ' (' + item.count + ')' : ''));
      if (state.section === item.id) button.setAttribute('aria-current', 'page');
      button.appendChild(el('span', item.label));
      if (item.count !== null) button.appendChild(el('span', String(item.count), 'count'));
      button.addEventListener('click', function () {
        state.section = item.id;
        state.query = '';
        search.value = '';
        render();
      });
      nav.appendChild(button);
    });
  }
  function render() {
    if (!state.data) return;
    var list = sections(state.data);
    var current = list.filter(function (item) { return item.id === state.section; })[0];
    if (!current) {
      state.section = 'overview';
      current = list[0];
    }
    renderNav();
    sectionLabel.textContent = current.label;
    clear(view);
    if (state.section === 'overview') renderOverview();
    else if (state.section === 'project') renderProject();
    else if (state.section === 'tasks') renderTasks();
    else if (state.section === 'invoices') renderInvoices();
    else if (state.section === 'documents') renderDocuments();
    else if (state.section === 'notes') renderNotes();
    else if (state.section === 'credentials') renderCredentials();
  }
  function renderOverview() {
    var data = state.data;
    var hero = el('section', '', 'hero');
    hero.appendChild(el('p', 'managr handover', 'eyebrow'));
    hero.appendChild(el('h1', data.handover.title));
    hero.appendChild(el('p', [data.source.companyName, data.handover.recipient].filter(Boolean).join(' · '), 'muted'));
    if (data.createdAt) hero.appendChild(el('p', 'Erstellt am ' + date(String(data.createdAt).slice(0, 10)), 'muted'));
    if (data.handover.expiresOn) hero.appendChild(el('p', 'Gültig bis ' + date(data.handover.expiresOn), 'muted'));
    view.appendChild(hero);
    if (data.handover.note) view.appendChild(card('Begleitnotiz', el('p', data.handover.note)));
    var stats = el('div', '', 'stats');
    [['Aufgaben', data.tasks.length], ['Rechnungen', data.invoices.length], ['Dokumente', data.documents.length], ['Zugänge', data.credentials.length], ['Notizen', data.notes.length]].forEach(function (row) {
      var box = el('div', '', 'stat');
      box.appendChild(el('span', String(row[1]), 'stat-value'));
      box.appendChild(el('span', row[0], 'stat-label'));
      stats.appendChild(box);
    });
    view.appendChild(stats);
    if (data.source.projectName) {
      var project = card('Projekt', null);
      project.appendChild(el('p', data.source.projectName, 'strong'));
      if (data.source.projectCustomer) project.appendChild(el('p', 'Kunde: ' + data.source.projectCustomer, 'muted'));
      if (data.source.projectNotes) project.appendChild(el('p', data.source.projectNotes, 'muted'));
      view.appendChild(project);
    }
    var quick = card('Bereiche', null);
    var links = el('div', '', 'quick');
    sections(data).filter(function (item) { return item.id !== 'overview'; }).forEach(function (item) {
      var button = el('button', item.label + (item.count !== null ? ' (' + item.count + ')' : ''), 'btn small quiet');
      button.type = 'button';
      button.addEventListener('click', function () { state.section = item.id; render(); });
      links.appendChild(button);
    });
    if (links.firstChild) quick.appendChild(links);
    else quick.appendChild(el('p', 'Keine weiteren Bereiche.', 'muted'));
    view.appendChild(quick);
  }
  function renderProject() {
    var data = state.data;
    var box = card('Projekt', null);
    box.appendChild(el('h1', data.source.projectName));
    var meta = [];
    if (data.source.projectCustomer) meta.push('Kunde: ' + data.source.projectCustomer);
    if (data.source.projectStatus) meta.push('Status: ' + status(data.source.projectStatus));
    if (data.source.projectStartedOn) meta.push('Beginn: ' + date(data.source.projectStartedOn));
    if (data.source.projectEndedOn) meta.push('Ende: ' + date(data.source.projectEndedOn));
    meta.forEach(function (line) { box.appendChild(el('p', line, 'muted')); });
    if (data.source.projectNotes) box.appendChild(el('p', data.source.projectNotes));
    view.appendChild(box);
  }
  function renderTasks() {
    var items = state.data.tasks.filter(function (task) {
      return matches([task.title, task.notes, task.status, task.area, task.taskType].join(' '));
    });
    if (!items.length) return view.appendChild(empty('Keine Aufgaben passen zur Suche.'));
    var list = el('div', '', 'card');
    items.forEach(function (task) {
      var row = el('article', '', 'row');
      var head = el('div', '', 'row-head');
      head.appendChild(el('h3', task.title));
      head.appendChild(el('span', status(task.status), 'pill ' + task.status));
      row.appendChild(head);
      var meta = [];
      if (task.deliverable) meta.push('Lieferung');
      if (task.dueDate) meta.push('Fällig ' + date(task.dueDate));
      if (task.taskType) meta.push(task.taskType);
      if (meta.length) row.appendChild(el('p', meta.join(' · '), 'muted'));
      if (task.notes) row.appendChild(el('p', task.notes));
      list.appendChild(row);
    });
    view.appendChild(list);
  }
  function findInvoiceDocument(invoice) {
    var title = 'Rechnung ' + invoice.number;
    var file = String(invoice.number || '').replace(/^#/, '') + '.pdf';
    return (state.data.documents || []).filter(function (doc) {
      return doc.title === title || doc.fileName === file;
    })[0] || null;
  }
  function renderInvoices() {
    var items = state.data.invoices.filter(function (invoice) {
      var lines = (invoice.lines || []).map(function (line) { return line.description; }).join(' ');
      return matches([invoice.number, invoice.customerName, invoice.status, invoice.notes, lines].join(' '));
    });
    if (!items.length) return view.appendChild(empty('Keine Rechnungen passen zur Suche.'));
    items.forEach(function (invoice) {
      var box = el('article', '', 'card');
      var head = el('div', '', 'row-head');
      head.appendChild(el('h3', invoice.number));
      head.appendChild(el('span', status(invoice.status), 'pill ' + invoice.status));
      box.appendChild(head);
      box.appendChild(el('p', [invoice.customerName, date(invoice.issueDate), invoice.dueDate ? 'fällig ' + date(invoice.dueDate) : ''].filter(Boolean).join(' · '), 'muted'));
      if (invoice.notes) box.appendChild(el('p', invoice.notes, 'muted'));
      var table = el('table', '', 'lines');
      var thead = el('thead');
      var headRow = el('tr');
      ['Beschreibung', 'Menge', 'Einzelpreis', 'Netto'].forEach(function (label) { headRow.appendChild(el('th', label)); });
      thead.appendChild(headRow);
      table.appendChild(thead);
      var tbody = el('tbody');
      (invoice.lines || []).forEach(function (line) {
        var row = el('tr');
        row.appendChild(el('td', line.description));
        row.appendChild(el('td', String(line.quantityMilli / 1000)));
        row.appendChild(el('td', money(line.unitNetCents)));
        row.appendChild(el('td', money(line.netCents)));
        tbody.appendChild(row);
      });
      table.appendChild(tbody);
      box.appendChild(table);
      box.appendChild(el('p', 'Netto ' + money(invoice.netCents) + ' · USt. ' + money(invoice.vatCents) + ' · Brutto ' + money(invoice.grossCents), 'totals'));
      var document_ = findInvoiceDocument(invoice);
      if (document_) {
        var open = el('button', 'Rechnung als PDF öffnen', 'btn small');
        open.type = 'button';
        open.addEventListener('click', function () { openDocument(document_); });
        box.appendChild(open);
      }
      view.appendChild(box);
    });
  }
  function fileBadge(doc) {
    var type = String(doc.mimeType || '').toLowerCase();
    var name = String(doc.fileName || '').toLowerCase();
    if (type === 'application/pdf' || name.slice(-4) === '.pdf') return 'PDF';
    if (type.indexOf('image/') === 0) return 'BILD';
    if (type.indexOf('text/') === 0) return 'TXT';
    return 'DATEI';
  }
  function renderDocuments() {
    var items = (state.data.documents || []).filter(function (doc) {
      return matches([doc.title, doc.fileName, doc.category, doc.notes].join(' '));
    });
    if (!items.length) return view.appendChild(empty('Keine Dokumente passen zur Suche.'));
    var groups = Object.create(null);
    items.forEach(function (doc) {
      var key = doc.category || 'other';
      if (!groups[key]) groups[key] = [];
      groups[key].push(doc);
    });
    Object.keys(groups).forEach(function (key) {
      var box = card(category(key), null);
      groups[key].forEach(function (doc) {
        var row = el('div', '', 'doc');
        row.appendChild(el('span', fileBadge(doc), 'badge'));
        var body = el('div', '', 'doc-body');
        body.appendChild(el('p', doc.title, 'strong'));
        body.appendChild(el('p', [doc.fileName, size(doc.sizeBytes), doc.notes].filter(Boolean).join(' · '), 'muted'));
        row.appendChild(body);
        var actions = el('div', '', 'doc-actions');
        var open = el('button', 'Öffnen', 'btn small');
        open.type = 'button';
        open.addEventListener('click', function () { openDocument(doc); });
        var download = el('button', 'Herunterladen', 'btn small quiet');
        download.type = 'button';
        download.addEventListener('click', function () { downloadDocument(doc); });
        actions.appendChild(open);
        actions.appendChild(download);
        row.appendChild(actions);
        box.appendChild(row);
      });
      view.appendChild(box);
    });
  }
  function renderNotes() {
    var items = (state.data.notes || []).filter(function (note) {
      return matches([note.title, note.body].join(' '));
    });
    if (!items.length) return view.appendChild(empty('Keine Notizen passen zur Suche.'));
    items.forEach(function (note) {
      var box = card(note.title, null);
      box.appendChild(el('p', note.body));
      view.appendChild(box);
    });
  }
  function renderCredentials() {
    var items = (state.data.credentials || []).filter(function (credential) {
      return matches([credential.label, credential.username, credential.url, credential.notes].join(' '));
    });
    if (!items.length) return view.appendChild(empty('Keine Zugänge passen zur Suche.'));
    view.appendChild(el('p', 'Behandle diese Zugänge als aktive Geheimnisse. Ändere sie nach der Übergabe, wenn der Empfänger keinen Zugriff behalten soll.', 'muted'));
    items.forEach(function (credential) {
      var box = card(credential.label, null);
      if (credential.username) box.appendChild(el('p', credential.username, 'muted'));
      if (credential.url && /^https?:\\/\\//i.test(credential.url)) {
        var link = el('a', credential.url);
        link.href = credential.url;
        link.target = '_blank';
        link.rel = 'noreferrer noopener';
        box.appendChild(link);
      }
      if (credential.notes) box.appendChild(el('p', credential.notes, 'muted'));
      var secret = el('code', '••••••••', 'secret');
      var show = el('button', 'Anzeigen', 'btn small quiet');
      show.type = 'button';
      show.addEventListener('click', function () {
        if (secret.dataset.shown === '1') {
          secret.textContent = '••••••••';
          secret.dataset.shown = '0';
          show.textContent = 'Anzeigen';
        } else {
          secret.textContent = credential.secret;
          secret.dataset.shown = '1';
          show.textContent = 'Verbergen';
        }
      });
      var copy = el('button', 'Kopieren', 'btn small quiet');
      copy.type = 'button';
      copy.addEventListener('click', function () {
        if (!navigator.clipboard) {
          copy.textContent = 'Nicht möglich';
          return;
        }
        navigator.clipboard.writeText(String(credential.secret || '')).then(function () {
          copy.textContent = 'Kopiert';
          setTimeout(function () { copy.textContent = 'Kopieren'; }, 1500);
        }).catch(function () {
          copy.textContent = 'Nicht möglich';
        });
      });
      var row = el('div', '', 'secret-row');
      row.appendChild(secret);
      row.appendChild(show);
      row.appendChild(copy);
      box.appendChild(row);
      view.appendChild(box);
    });
  }
  function documentBlob(doc) {
    return new Blob([b64(doc.dataBase64 || '')], { type: doc.mimeType || 'application/octet-stream' });
  }
  function downloadDocument(doc) {
    var url = URL.createObjectURL(documentBlob(doc));
    var link = document.createElement('a');
    link.href = url;
    link.download = doc.fileName || 'dokument';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function closeModal() {
    if (modal && modal.parentNode) modal.parentNode.removeChild(modal);
    modal = null;
    if (modalUrl) {
      URL.revokeObjectURL(modalUrl);
      modalUrl = null;
    }
    document.body.style.overflow = '';
  }
  function openDocument(doc) {
    closeModal();
    var url = URL.createObjectURL(documentBlob(doc));
    modalUrl = url;
    var overlay = el('div', '', 'modal');
    var box = el('div', '', 'modal-box');
    var head = el('div', '', 'modal-head');
    head.appendChild(el('h2', doc.title));
    var close = el('button', 'Schließen', 'btn small quiet');
    close.type = 'button';
    close.addEventListener('click', closeModal);
    head.appendChild(close);
    box.appendChild(head);
    var body = el('div', '', 'modal-body');
    var type = String(doc.mimeType || '').toLowerCase();
    if (type.indexOf('image/') === 0) {
      var image = el('img');
      image.src = url;
      image.alt = doc.title;
      body.appendChild(image);
    } else if (type === 'application/pdf') {
      var frame = el('iframe');
      frame.src = url;
      frame.title = doc.title;
      body.appendChild(frame);
    } else if (type.indexOf('text/') === 0 || type === 'application/json' || type === 'application/xml') {
      try {
        var bytes = b64(doc.dataBase64);
        var slice = bytes.subarray(0, 262144);
        body.appendChild(el('pre', new TextDecoder('utf-8').decode(slice)));
        if (bytes.length > slice.length) body.appendChild(el('p', 'Die Vorschau ist auf 256 KB begrenzt.', 'muted'));
      } catch (error) {
        body.appendChild(el('p', 'Keine Vorschau möglich.', 'muted'));
      }
    } else {
      body.appendChild(el('p', 'Für diesen Dateityp gibt es keine Vorschau. Bitte herunterladen.', 'muted'));
    }
    box.appendChild(body);
    var foot = el('div', '', 'modal-foot');
    var download = el('a', 'Herunterladen', 'btn');
    download.href = url;
    download.download = doc.fileName || 'dokument';
    foot.appendChild(download);
    box.appendChild(foot);
    overlay.appendChild(box);
    overlay.addEventListener('click', function (event) {
      if (event.target === overlay) closeModal();
    });
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';
    modal = overlay;
  }
  unlock.addEventListener('submit', async function (event) {
    event.preventDefault();
    statusMessage.textContent = 'Entschlüssele …';
    try {
      var passphrase = pass.value.normalize('NFKC');
      var material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
      var key = await crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: b64(envelope.salt), iterations: envelope.iterations, hash: 'SHA-256' },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
      );
      var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(envelope.iv) }, key, b64(envelope.data));
      var data = JSON.parse(new TextDecoder().decode(plain));
      pass.value = '';
      statusMessage.textContent = '';
      state.data = data;
      state.section = 'overview';
      state.query = '';
      search.value = '';
      sideTitle.textContent = data.handover.title;
      sideMeta.textContent = [data.source.companyName, data.handover.recipient, String(data.createdAt || '').slice(0, 10)].filter(Boolean).join(' · ');
      unlockWrap.hidden = true;
      workspace.hidden = false;
      render();
    } catch (error) {
      statusMessage.textContent = 'Die Passphrase öffnet dieses Dossier nicht, oder die Datei wurde verändert.';
    }
  });
  search.addEventListener('input', function () {
    state.query = normalize(search.value.trim());
    render();
  });
  lock.addEventListener('click', function () {
    closeModal();
    state.data = null;
    state.query = '';
    search.value = '';
    clear(view);
    clear(nav);
    workspace.hidden = true;
    unlockWrap.hidden = false;
    pass.value = '';
    pass.focus();
    statusMessage.textContent = 'Dossier gesperrt.';
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') closeModal();
  });
  pass.focus();
})();
`;

/** A single offline HTML file: an explorer UI, WebCrypto, and no network. */
export function renderHandoverDossier(envelope: HandoverEnvelope): string {
  const embedded = JSON.stringify(envelope);
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-src blob:; media-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'">
<title>managr handover dossier</title>
<style>
:root { color-scheme: light; --ink:#1d2a24; --muted:#66736b; --line:#dfe5e0; --card:#fff; --paper:#f3f5f2; --pine:#1f5c46; --pine-deep:#174536; --clay:#9b4a34; --amber:#b27a1f; --moss:#3f6b4f; }
* { box-sizing:border-box; }
html, body { margin:0; min-height:100%; }
body { background:var(--paper); color:var(--ink); font:16px/1.5 ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }
button, input { font:inherit; }
[hidden] { display:none !important; }
a { color:var(--pine); }
a:hover { text-decoration:underline; }
.brand { margin:0; font-weight:700; color:var(--pine); letter-spacing:.02em; }
.eyebrow { margin:0; text-transform:uppercase; letter-spacing:.08em; font-size:.7rem; font-weight:700; color:var(--pine); }
.muted { color:var(--muted); font-size:.875rem; }
.strong { font-weight:600; }
.unlock-wrap { min-height:100dvh; display:grid; place-items:center; padding:1.5rem; }
.unlock { width:min(28rem,100%); background:var(--card); border:1px solid var(--line); border-radius:1.25rem; padding:1.5rem; display:grid; gap:1rem; box-shadow:0 20px 60px rgba(20,40,30,.08); }
.unlock h1 { margin:.25rem 0 0; font-size:1.6rem; line-height:1.15; }
.unlock label { display:grid; gap:.35rem; font-size:.85rem; font-weight:600; }
.unlock input { min-height:2.75rem; border:1px solid var(--line); border-radius:.7rem; padding:0 .75rem; }
#workspace { display:grid; grid-template-columns:18rem minmax(0,1fr); min-height:100dvh; }
#sidebar { background:#fff; border-right:1px solid var(--line); padding:1.25rem; display:flex; flex-direction:column; gap:1.25rem; position:sticky; top:0; height:100dvh; overflow:auto; }
.side-head h1 { font-size:1.25rem; line-height:1.2; margin:.25rem 0; }
#nav { display:grid; gap:.25rem; }
.nav-item { display:flex; justify-content:space-between; align-items:center; gap:.5rem; min-height:2.75rem; border:0; border-radius:.75rem; background:transparent; color:var(--ink); padding:0 .75rem; text-align:left; cursor:pointer; }
.nav-item:hover { background:var(--paper); }
.nav-item.active { background:var(--pine); color:#fff; }
.count { font-size:.75rem; opacity:.75; }
.side-foot { margin:auto 0 0; font-size:.75rem; color:var(--muted); }
#main { min-width:0; padding:1.25rem clamp(1rem,4vw,3rem) 4rem; }
.topbar { display:flex; align-items:center; gap:.75rem; flex-wrap:wrap; margin-bottom:1.5rem; position:sticky; top:0; background:rgba(243,245,242,.96); padding:.75rem 0; z-index:5; border-bottom:1px solid transparent; }
#search { flex:1; min-width:12rem; min-height:2.75rem; border:1px solid var(--line); border-radius:.75rem; background:#fff; padding:0 .75rem; }
#section-label { font-weight:600; }
.card { background:var(--card); border:1px solid var(--line); border-radius:1rem; padding:1rem; margin-bottom:1rem; }
.card h2 { font-size:1.1rem; margin:0 0 .5rem; }
.hero { padding:1rem 0 1.5rem; }
.hero h1 { font-size:clamp(1.6rem,4vw,2.4rem); line-height:1.1; margin:.25rem 0; }
.stats { display:grid; grid-template-columns:repeat(auto-fit,minmax(8rem,1fr)); gap:.75rem; margin:1rem 0; }
.stat { background:var(--card); border:1px solid var(--line); border-radius:1rem; padding:1rem; }
.stat-value { display:block; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:1.5rem; }
.stat-label { display:block; color:var(--muted); font-size:.75rem; text-transform:uppercase; letter-spacing:.04em; }
.row, .doc { border-top:1px solid var(--line); padding:.85rem 0; }
.row:first-child, .doc:first-child { border-top:0; }
.row-head { display:flex; justify-content:space-between; align-items:flex-start; gap:.75rem; }
.row-head h3 { margin:0; font-size:1rem; }
.pill { display:inline-flex; align-items:center; border-radius:999px; padding:.15rem .55rem; font-size:.75rem; background:#eef1ee; color:var(--muted); white-space:nowrap; }
.pill.issued, .pill.open, .pill.doing { background:#e7f1ea; color:var(--pine); }
.pill.paid, .pill.done { background:#e7f1ea; color:var(--moss); }
.pill.draft { background:#f6efdf; color:var(--amber); }
.pill.void { background:#f4e6e2; color:var(--clay); }
.lines { width:100%; border-collapse:collapse; font-size:.875rem; margin-top:.75rem; }
.lines th, .lines td { text-align:left; padding:.4rem .5rem; border-top:1px solid var(--line); vertical-align:top; }
.lines th { color:var(--muted); font-size:.7rem; text-transform:uppercase; letter-spacing:.04em; }
.totals { margin-top:.5rem; font-family:ui-monospace, SFMono-Regular, Menlo, monospace; font-size:.875rem; }
.btn { display:inline-flex; align-items:center; justify-content:center; min-height:2.5rem; border:0; border-radius:999px; background:var(--pine); color:#fff; padding:0 1rem; font-weight:600; text-decoration:none; cursor:pointer; }
.btn:hover { background:var(--pine-deep); }
.btn.quiet { background:#fff; color:var(--ink); border:1px solid var(--line); }
.btn.small { min-height:2rem; padding:0 .75rem; font-size:.8rem; }
.quick { display:flex; flex-wrap:wrap; gap:.5rem; }
.doc { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:.75rem; align-items:center; }
.badge { display:inline-flex; align-items:center; justify-content:center; width:3rem; height:3rem; border-radius:.75rem; background:var(--paper); font-size:.65rem; font-weight:700; color:var(--pine); }
.doc-body p { margin:.1rem 0; }
.doc-actions { display:flex; gap:.4rem; flex-wrap:wrap; justify-content:flex-end; }
.secret-row { display:flex; flex-wrap:wrap; align-items:center; gap:.5rem; margin-top:.5rem; }
.secret { font-family:ui-monospace, SFMono-Regular, Menlo, monospace; background:var(--paper); border-radius:.4rem; padding:.2rem .45rem; word-break:break-all; }
.empty { color:var(--muted); padding:2rem 0; text-align:center; }
.modal { position:fixed; inset:0; background:rgba(20,30,25,.55); display:grid; place-items:center; padding:1rem; z-index:50; }
.modal-box { width:min(64rem,100%); max-height:92dvh; background:var(--card); border-radius:1rem; display:flex; flex-direction:column; overflow:hidden; }
.modal-head, .modal-foot { display:flex; align-items:center; justify-content:space-between; gap:1rem; padding:.75rem 1rem; border-bottom:1px solid var(--line); }
.modal-foot { border-top:1px solid var(--line); border-bottom:0; justify-content:flex-end; }
.modal-head h2 { margin:0; font-size:1rem; }
.modal-body { overflow:auto; padding:1rem; min-height:0; }
.modal-body img { max-width:100%; height:auto; }
.modal-body iframe { width:100%; height:70dvh; border:0; }
.modal-body pre { white-space:pre-wrap; word-break:break-word; font-size:.85rem; }
@media (max-width:760px) {
  #workspace { grid-template-columns:1fr; }
  #sidebar { position:static; height:auto; border-right:0; border-bottom:1px solid var(--line); padding:1rem; }
  #nav { display:flex; gap:.35rem; overflow-x:auto; padding-bottom:.25rem; }
  .nav-item { white-space:nowrap; }
  .side-foot { display:none; }
  #main { padding:1rem; }
  .topbar { position:static; }
  .doc { grid-template-columns:auto minmax(0,1fr); }
  .doc-actions { grid-column:1 / -1; justify-content:flex-start; }
}
</style>
</head>
<body>
<div id="unlock-wrap" class="unlock-wrap">
  <form id="unlock" class="unlock" autocomplete="off">
    <p class="brand">managr</p>
    <div>
      <p class="eyebrow">Handover dossier</p>
      <h1>Verschlüsselte Übergabe</h1>
      <p class="muted">Dieses Dossier ist verschlüsselt. Die Passphrase wurde getrennt übermittelt. Die Entschlüsselung passiert in diesem Browser; es werden keine Daten gesendet.</p>
    </div>
    <label>Passphrase <input id="pass" type="password" required autocomplete="off"></label>
    <button class="btn" type="submit">Dossier öffnen</button>
    <p id="status" class="muted" role="status" aria-live="polite"></p>
  </form>
</div>
<div id="workspace" hidden>
  <aside id="sidebar">
    <div class="side-head">
      <p class="brand">managr</p>
      <p class="eyebrow">Übergabe</p>
      <h1 id="side-title"></h1>
      <p id="side-meta" class="muted"></p>
    </div>
    <nav id="nav" aria-label="Bereiche"></nav>
    <p class="side-foot">Offline-Dossier. Keine Verbindung.</p>
  </aside>
  <main id="main">
    <header class="topbar">
      <span id="section-label"></span>
      <input id="search" type="search" placeholder="Im aktuellen Bereich suchen …" aria-label="Im aktuellen Bereich suchen">
      <button id="lock" class="btn small quiet" type="button">Sperren</button>
    </header>
    <div id="view"></div>
  </main>
</div>
<script type="application/json" id="${HANDOVER_HTML_MARKER_ID}">${embedded}</script>
<script>${script}</script>
</body>
</html>`;
}
