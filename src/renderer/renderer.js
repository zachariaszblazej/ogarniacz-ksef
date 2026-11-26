const $ = id => document.getElementById(id);
api.version().then(v => { $('version').textContent = 'v' + v; });
$('help-btn').onclick = () => api.openHelp();
const paths = { inv: null, xml: null, pdf: null, led: null };
let fullPlan = [];      // plan z matchera (indeks = id zmatchowanej operacji)
let matchOn = [];       // przełączniki operacji
let cellOff = new Set(); // wyłączone komórki: "id:b" / "id:c" / "id:f"
let pickInv = new Set(); // G/H, w których wybrano datę z faktury zamiast tej z ewidencji: "id:g" / "id:h"
let dateCells = []; // komórki G/H tabeli dopasowanych: { td, i, col } - do przerysowania po zmianie ustawienia
let matchedRecs = [];   // rekordy faktur dopasowanych (indeks = id w fullPlan); state: 'matched' | 'rejected' | 'gone'
let unmatchedRecs = []; // rekordy tabeli niedopasowanych; przeniesione do dopasowanych mają movedTo (id w fullPlan)
const CELLS = ['b', 'c', 'f', 'g', 'h'];

// Nowe operacje (z faktur niezmatchowanych z powodu braku matchy)
let additions = [];       // z matchera (indeks = id)
let freeRows = {};        // arkusz -> [{ row, lp }] wolne wiersze
let addOn = [];           // przełączniki: czy dopisać fakturę
let fuelOn = [];          // rodzaj kosztu per faktura: '' (zwykły) | 'fuel' (paliwo, S-U) | 'inni' (X, Y) - wzajemnie wykluczające się
let eEdit = [];           // ręcznie poprawiona nazwa firmy (kol. E) per nowa operacja; '' = propozycja programu
let zlEdit = [];          // tekst z kolumny "ZL" -> kol. D nowego wiersza
let noteEdit = [];        // tekst z kolumny "Uwagi" -> kol. Z nowego wiersza
const kindOf = (a, id) => (a.cost ? fuelOn[id] || '' : '');
let addCellOff = new Set(); // wyłączone komórki nowych operacji: "id:b" / "id:c" / "id:e" / "id:f" / "id:amount"
const ADD_CELLS = ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'net', 'gross', 'vat', 'z'];
// które komórki kwot dotyczą danej faktury: zwykłej (netto/brutto/VAT) albo paliwowej (tylko T)
const AMOUNT_KEYS = ['net', 'gross', 'vat'];
const isFuelAdd = (a, id) => kindOf(a, id) === 'fuel';

function setPath(key, p) {
    if (!p) return;
    paths[key] = p;
    $('f-' + key).textContent = p;
    $('p-' + key).classList.add('set');
    if (key === 'led') $('d-led').classList.add('hidden'); // data dotyczyła poprzednio dopasowanego pliku
    $('run').disabled = !(paths.inv && paths.xml && paths.pdf && paths.led);
}

$('b-inv').onclick = async () => setPath('inv', await api.pickFile('Lista faktur od księgowej'));
const LEDGER_OPEN_MSG = 'Plik ewidencji jest otwarty (prawdopodobnie w Excelu). Dopasowanie zadziała, ale zapis zmian będzie możliwy dopiero po zamknięciu pliku.';

$('b-led').onclick = async () => {
    const p = await api.pickFile('Ewidencja operacji finansowych');
    setPath('led', p);
    if (p && await api.ledgerLocked(p)) showMsg(LEDGER_OPEN_MSG);
};
$('b-xml').onclick = async () => setPath('xml', await api.pickDir('Folder z fakturami XML (nr KSEF.xml)'));
$('b-pdf').onclick = async () => setPath('pdf', await api.pickDir('Folder z fakturami PDF (nr KSEF.pdf)'));

// ---- Tryb wczytywania: jeden folder (lista ZAKUP + XML + PDF) albo osobno; ustawienie pamiętane między sesjami ----
function applyMode(bundle) {
    for (const id of ['p-inv', 'p-xml', 'p-pdf']) $(id).classList.toggle('hidden', bundle);
    $('p-bundle').classList.toggle('hidden', !bundle);
    $('pickers').style.setProperty('--picker-count', bundle ? 2 : 4);
}

// Czyści wybór listy, XML i PDF (ewidencja zostaje)
function clearSourcePaths() {
    paths.inv = paths.xml = paths.pdf = null;
    for (const k of ['inv', 'xml', 'pdf', 'bundle']) {
        $('f-' + k).textContent = k === 'inv' ? 'Nie wybrano pliku' : 'Nie wybrano folderu';
        $('p-' + k).classList.remove('set');
    }
    $('run').disabled = true;
}

$('bundle-toggle').checked = localStorage.getItem('bundleMode') !== '0'; // domyślnie włączony
applyMode($('bundle-toggle').checked);
$('bundle-toggle').onchange = () => {
    localStorage.setItem('bundleMode', $('bundle-toggle').checked ? '1' : '0');
    clearSourcePaths();
    applyMode($('bundle-toggle').checked);
};

// Ustawienie (pamiętane między sesjami, domyślnie włączone): opłacone pozycje - tylko informacja zamiast przełącznika dat
let paidInfo = localStorage.getItem('paidInfo') !== '0';
$('paid-info-toggle').checked = paidInfo;
$('paid-info-toggle').onchange = () => {
    paidInfo = $('paid-info-toggle').checked;
    localStorage.setItem('paidInfo', paidInfo ? '1' : '0');
    // wybór „z faktury” w opłaconych pozycjach nie ma sensu, gdy pokazujemy tylko informację
    if (paidInfo) fullPlan.forEach((p, id) => { if (p.paidBoth) { pickInv.delete(id + ':g'); pickInv.delete(id + ':h'); } });
    for (const { td, i, col } of dateCells) {
        td.replaceChildren();
        td.className = '';
        dateStatusCell(td, fullPlan[i], i, col);
    }
    refreshFillState();
};

$('b-bundle').onclick = async () => {
    const res = await api.pickBundle('Folder z fakturami (lista ZAKUP, folder XML, folder PDF)');
    if (!res) return;
    if (!res.ok) return showMsg('Błąd: ' + res.error);
    clearMsgs();
    setPath('inv', res.inv);
    setPath('xml', res.xml);
    setPath('pdf', res.pdf);
    const f = $('f-bundle');
    f.replaceChildren();
    for (const [label, p] of [['Lista faktur', res.inv], ['Folder XML', res.xml], ['Folder PDF', res.pdf]]) {
        const line = document.createElement('div');
        const b = document.createElement('b');
        b.textContent = label + ': ';
        line.append(b, p);
        f.append(line);
    }
    $('p-bundle').classList.add('set');
};

// Przycisk otwierający PDF faktury; nieaktywny, gdy pliku nie ma w folderze
function pdfButton(r) {
    const b = document.createElement('button');
    b.className = 'ghost pdf-btn';
    b.textContent = 'PDF';
    b.disabled = !r.pdf;
    b.title = r.pdf ? 'Otwórz fakturę PDF' : 'Brak pliku PDF w wybranym folderze';
    b.onclick = async () => {
        const res = await api.openPdf(r.ksef);
        if (!res.ok) showMsg('Błąd: ' + res.error);
    };
    return b;
}

function fill(tbody, rows, keys, numKey) {
    tbody.replaceChildren();
    if (!rows.length) {
        const tr = tbody.insertRow();
        const td = tr.insertCell();
        td.colSpan = keys.length;
        td.className = 'empty';
        td.textContent = 'Brak rekordów';
        return;
    }
    for (const r of rows) {
        const tr = tbody.insertRow();
        for (const k of keys) {
            const td = tr.insertCell();
            if (k === 'pdf') { td.appendChild(pdfButton(r)); continue; }
            td.textContent = r[k] ?? '';
            if (k === numKey) td.className = 'num';
        }
    }
}

// Komunikaty jako toasty: zostają, dopóki użytkownik nie kliknie OK
function showMsg(text, info) {
    const t = document.createElement('div');
    t.className = 'toast' + (info ? ' info' : '');
    t.setAttribute('role', 'alert');
    const p = document.createElement('span');
    p.className = 'toast-text';
    p.textContent = text;
    const ok = document.createElement('button');
    ok.className = 'toast-ok';
    ok.textContent = 'OK';
    ok.onclick = () => t.remove();
    t.append(p, ok);
    $('toasts').append(t);
    ok.focus(); // Enter lub spacja zamyka toast; reszta programu jest zablokowana nakładką
}

const clearMsgs = () => $('toasts').replaceChildren();

// Okno potwierdzenia: pierwszy przycisk -> true, drugi lub Esc -> false (zamyka tylko to okno)
function askConfirm(text, okLabel = 'OK', cancelLabel = 'Anuluj') {
    return new Promise(resolve => {
        $('cf-text').textContent = text;
        $('cf-ok').textContent = okLabel;
        $('cf-cancel').textContent = cancelLabel;
        $('confirm').classList.remove('hidden');
        $('cf-cancel').focus(); // bezpieczniejszy domyślny wybór przy kasowaniu pracy
        const onKey = e => { if (e.key === 'Escape') close(false); };
        const close = result => {
            $('confirm').classList.add('hidden');
            $('cf-ok').onclick = $('cf-cancel').onclick = null;
            document.removeEventListener('keydown', onKey);
            resolve(result);
        };
        document.addEventListener('keydown', onKey);
        $('cf-ok').onclick = () => close(true);
        $('cf-cancel').onclick = () => close(false);
    });
}

// Praca jest w programie, gdy wyświetlone są wyniki dopasowania
async function confirmDiscard() {
    const hasWork = !$('stats').classList.contains('hidden');
    return !hasWork || await askConfirm('To skasuje obecną pracę. Czy na pewno chcesz kontynuować?');
}

$('run').onclick = async () => {
    if (!(await confirmDiscard())) return;
    clearMsgs();
    $('run').disabled = true;
    $('run').textContent = 'Liczę…';
    const res = await api.match(paths.inv, paths.led, paths.xml, paths.pdf);
    $('run').textContent = 'Dopasuj';
    $('run').disabled = false;
    if (!res.ok) return showMsg('Błąd: ' + res.error);

    const { matched, unmatched, already, total, months, plan, additions: adds, free, ledgerMtimeMs } = res.result;
    $('d-led').textContent = 'Data modyfikacji: ' + new Date(ledgerMtimeMs).toLocaleString('pl-PL');
    $('d-led').classList.remove('hidden');
    if (await api.ledgerLocked(paths.led)) showMsg(LEDGER_OPEN_MSG);
    fullPlan = plan;
    matchOn = plan.map(() => true);
    cellOff = new Set();
    pickInv = new Set();
    additions = adds;
    freeRows = free;
    addOn = adds.map(a => !a.latent); // dopisanie „latent” włącza dopiero wybór „Dodaj jako nową operację”
    fuelOn = adds.map(() => '');
    eEdit = adds.map(() => '');
    zlEdit = adds.map(() => '');
    noteEdit = adds.map(() => '');
    addCellOff = new Set();
    if (!months.length) showMsg('W ewidencji nie znaleziono arkuszy z nazwami miesięcy.', true);

    matchedRecs = matched.map(m => ({ ...m, state: 'matched' }));
    unmatchedRecs = unmatched;
    renderMatched();
    renderRejected();
    renderUnmatched();
    fill($('t-already'), already, ['pdf', 'date', 'ksef', 'contractor', 'amount'], 'amount');
    $('c-already').textContent = 'Liczba rekordów: ' + already.length;
    $('s-already').textContent = already.length;
    $('c-bad').textContent = 'Liczba rekordów: ' + unmatched.length;
    $('s-total').textContent = total;
    $('s-bad').textContent = unmatched.length;
    $('stats').classList.remove('hidden');
    refreshFillState();
};

// ---- Przełącznik (switch) ----
function makeSwitch(title, onChange, checked = true) {
    const sw = document.createElement('label');
    sw.className = 'switch';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.title = title;
    cb.onchange = () => onChange(cb.checked);
    const knob = document.createElement('span');
    knob.className = 'knob';
    sw.append(cb, knob);
    return sw;
}

// Etykieta przy kursorze (w prawym górnym rogu): FAKTURA albo EWIDENCJA nad datą do wyboru
const cursorTip = document.createElement('div');
cursorTip.className = 'cursor-tip hidden';
document.body.append(cursorTip);
function moveTip(e) {
    cursorTip.style.left = Math.min(e.clientX + 12, window.innerWidth - cursorTip.offsetWidth - 4) + 'px';
    cursorTip.style.top = Math.max(e.clientY - 26, 4) + 'px';
}
function showTip(text, e) {
    cursorTip.textContent = text;
    cursorTip.classList.remove('hidden');
    moveTip(e);
}
const hideTip = () => cursorTip.classList.add('hidden');

// Podpowiedź przy kursorze dla klikalnej ikony "!!!"
function bindTip(el, text) {
    el.setAttribute('aria-label', text);
    el.addEventListener('mouseenter', e => showTip(text, e));
    el.addEventListener('mousemove', moveTip);
    el.addEventListener('mouseleave', hideTip);
}

// operacje zajęte przez aktualnie dopasowane faktury (auto i ręczne); odrzucone dopasowanie zwalnia swoją operację
const usedOpKeys = () => new Set(matchedRecs.filter(r => r.state === 'matched' && r.opKey).map(r => r.opKey));
// operacje (ta sama kwota lub ±1 grosz), które nie są już zajęte przez inną dopasowaną fakturę
function availableNear(rec) {
    const used = usedOpKeys();
    if (rec.state === 'matched') used.delete(rec.opKey); // własna operacja faktury nadal jest do wyboru
    return (rec.nearOps || []).filter(o => !used.has(o.key));
}

// Ostrzeżenie przy niedopasowanej fakturze: są operacje pasujące lub różniące się o 1 grosz; kliknięcie otwiera listę do wyboru
const hasAddOption = rec => rec.latentAddId !== undefined; // faktura z wieloma dopasowaniami może być też dopisana jako nowa
function nearWarning(rec) {
    if (!availableNear(rec).length && !hasAddOption(rec)) return null;
    const w = document.createElement('span');
    w.className = 'near-warn';
    w.textContent = '!!!';
    bindTip(w, rec.rejected
        ? 'Ta faktura była dopasowana, ale została odrzucona. Kliknij, jeśli chcesz dowiedzieć się więcej.'
        : rec.hasExact
            ? 'Jest więcej niż 1 możliwe dopasowanie dla tej faktury. Kliknij, aby dowiedzieć się więcej'
            : 'Są niedopasowane operacje różniące się o 1 grosz od tej faktury: Kliknij, aby dowiedzieć się więcej');
    w.onclick = () => openNearModal(rec);
    return w;
}

// Znacznik ręcznie dopasowanej faktury w tabeli dopasowanych; kliknięcie cofa dopasowanie
function manualMarker(planId) {
    const w = document.createElement('span');
    w.className = 'near-warn';
    w.textContent = '!!!';
    bindTip(w, 'Dopasowana ręcznie. Kliknij, aby przenieść z powrotem do niedopasowanych');
    w.onclick = () => { hideTip(); unmatchManual(planId); };
    return w;
}

// Znacznik faktury przywróconej z odrzuconych do dopasowanych; kliknięcie otwiera listę operacji jak w odrzuconych
function restoredMarker(rec) {
    const w = document.createElement('span');
    w.className = 'near-warn';
    w.textContent = '!!!';
    bindTip(w, 'Ta faktura była w odrzuconych dopasowanych. Kliknij, aby dowiedzieć się więcej');
    w.onclick = () => openNearModal(rec);
    return w;
}

// ---- Okno z listą potencjalnych operacji dla faktury ----
let nearRec = null; // faktura, dla której otwarto okno
let nearSel = null; // wybrana operacja (null = nic nie wybrano)
let nearAddCb = null; // pole „Dodaj jako nową operację” (null, gdy faktura go nie ma)
let nearAddInitial = false; // stan tego pola w chwili otwarcia okna

// Zatwierdź jest aktywne po wyborze operacji albo po zmianie pola „Dodaj jako nową operację”
function updateNearOk() {
    const addChanged = Boolean(nearAddCb) && nearAddCb.checked !== nearAddInitial;
    $('nm-ok').disabled = !(nearSel || addChanged);
}

// Dopisanie faktury jako nowej operacji: przełącznik w tabeli niedopasowanych pojawia się (want) albo znika
function setAddNew(rec, want) {
    if (want) {
        rec.addId = rec.latentAddId;
        rec.canFuel = true;
        rec.canInni = true;
        addOn[rec.addId] = true;
    } else if (rec.addId !== undefined) {
        addOn[rec.addId] = false;
        rec.addId = undefined;
        rec.canFuel = false;
        rec.canInni = false;
    }
    renderUnmatched();
    refreshFillState();
}

function openNearModal(rec) {
    hideTip();
    nearRec = rec;
    nearSel = null;
    nearAddCb = null;
    nearAddInitial = false;
    // numer KSEF jest hiperłączem otwierającym PDF faktury (bez linku, gdy pliku PDF nie ma)
    let ksefEl;
    if (rec.pdf) {
        ksefEl = document.createElement('a');
        ksefEl.href = '#';
        ksefEl.className = 'pdf-link';
        ksefEl.title = 'Otwórz fakturę PDF';
        ksefEl.onclick = async e => {
            e.preventDefault();
            const res = await api.openPdf(rec.ksef);
            if (!res.ok) showMsg('Błąd: ' + res.error);
        };
    } else {
        ksefEl = document.createElement('span');
        ksefEl.title = 'Brak pliku PDF w wybranym folderze';
    }
    ksefEl.textContent = rec.ksef;
    $('nm-sub').replaceChildren('Faktura ', ksefEl, ` – kwota brutto ${rec.amount}. Wybierz dokładnie jedną operację.`);
    const body = $('nm-body');
    body.replaceChildren();
    for (const o of availableNear(rec)) {
        const tr = body.insertRow();
        tr.className = 'pick-row';
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'nm-op';
        radio.onchange = () => {
            nearSel = o;
            if (nearAddCb) nearAddCb.checked = false; // wybór operacji wyklucza dopisanie jako nowej
            updateNearOk();
        };
        tr.insertCell().appendChild(radio);
        tr.onclick = () => { radio.checked = true; radio.onchange(); };
        for (const [v, cls] of [[o.lp, ''], [o.zl, ''], [o.firma, ''], [(o.gross / 100).toFixed(2), 'num'], [o.uwagi, '']]) {
            const td = tr.insertCell();
            td.textContent = v ?? '';
            if (cls) td.className = cls;
        }
    }
    if (hasAddOption(rec)) {
        // ostatnia opcja: dopisanie faktury jako nowej operacji; zostaje na liście i można ją później odznaczyć
        const tr = body.insertRow();
        tr.className = 'pick-row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = rec.addId !== undefined && addOn[rec.addId];
        nearAddCb = cb;
        nearAddInitial = cb.checked;
        cb.onchange = () => {
            if (cb.checked) {
                nearSel = null; // dopisanie wyklucza wybór operacji
                for (const r of body.querySelectorAll('input[type=radio]')) r.checked = false;
            }
            updateNearOk();
        };
        tr.insertCell().appendChild(cb);
        tr.onclick = e => { if (e.target !== cb) { cb.checked = !cb.checked; cb.onchange(); } };
        const td = tr.insertCell();
        td.colSpan = 5;
        td.textContent = 'Dodaj jako nową operację';
        td.style.fontWeight = '600';
    }
    $('nm-ok').disabled = true;
    $('near-modal').classList.remove('hidden');
}

function closeNearModal() {
    $('near-modal').classList.add('hidden');
    nearRec = null;
    nearSel = null;
    nearAddCb = null;
}

$('nm-close').onclick = closeNearModal;
document.addEventListener('keydown', e => {
    // Esc zamyka okno z listą, chyba że właśnie widoczne jest okno potwierdzenia (to zamyka swój własny handler)
    if (e.key === 'Escape' && !$('near-modal').classList.contains('hidden') && $('confirm').classList.contains('hidden')) closeNearModal();
});

// Przywrócona faktura (dopasowana, ale wcześniej odrzucona) przy zmianie wyboru wraca do stanu odrzuconej,
// dzięki czemu dalej działa ta sama obsługa co dla faktur z tabeli odrzuconych
function detachRestored(rec) {
    if (rec.state !== 'matched') return;
    matchOn[matchedRecs.indexOf(rec)] = false;
    rec.state = 'rejected';
}

$('nm-ok').onclick = async () => {
    if (!nearRec) return;
    const rec = nearRec;
    const fromMatched = rec.state === 'matched';
    if (!nearSel) {
        // zmieniono tylko pole „Dodaj jako nową operację” (zaznaczone albo odznaczone)
        if (!nearAddCb || nearAddCb.checked === nearAddInitial) return;
        const want = nearAddCb.checked;
        closeNearModal();
        if (rec.state === 'rejected' || fromMatched) { // dopisanie jako nowa przenosi fakturę do niedopasowanych
            if (want) {
                detachRestored(rec);
                rejectedToUnmatched(rec);
            }
            return;
        }
        setAddNew(rec, want);
        return;
    }
    const op = nearSel;
    if (fromMatched && op.key === rec.opKey) return closeNearModal(); // ta sama operacja: bez zmian
    const ok = await askConfirm(`Czy chcesz dopasować fakturę do operacji Lp ${op.lp}, Firma ${op.firma || '—'}?`, 'Tak', 'Nie');
    if (!ok) return; // Nie: zamyka tylko okno potwierdzenia
    const res = await api.manualMatch(rec.nearId, op.key);
    closeNearModal();
    if (!res.ok) return showMsg('Błąd: ' + res.error);
    if (res.planId !== fullPlan.length) return showMsg('Błąd: niespójny stan programu – uruchom „Dopasuj” ponownie.');
    detachRestored(rec);
    addMatchedFrom(rec, op, res);
};

// Dane faktury (nie operacji) przenoszone między tabelami: kandydaci, możliwość dopisania, terminy, PDF
function carry(s) {
    const slot = s.addSlot ?? s.addId ?? s.latentAddId;
    return {
        nearId: s.nearId, nearOps: s.nearOps, hasExact: s.hasExact, latentAddId: slot, addSlot: slot,
        due: s.due, paid: s.paid, shortName: s.shortName ?? s.contractor, pdf: s.pdf,
    };
}

// Końcówka ręcznego dopasowania. src: niedopasowana faktura (z śladem ręcznego dopasowania)
// albo odrzucone dopasowanie (wraca do dopasowanych z informacyjnym znacznikiem, że było odrzucone)
function addMatchedFrom(src, op, res) {
    fullPlan.push(res.item);
    matchOn.push(true);
    const base = { ...res.record, ...carry(src), opKey: op.key, state: 'matched' };
    if (src.state === 'rejected') {
        src.state = 'gone';
        matchedRecs.push({ ...base, manual: false, restored: true });
    } else {
        // faktura trafia na koniec listy dopasowanych, a z niedopasowanych znika
        matchedRecs.push({ ...base, manual: true, fromRec: src });
        src.movedTo = res.planId;
        if (src.addId !== undefined) {
            src.prevAdd = addOn[src.addId];
            addOn[src.addId] = false; // nie dopisujemy jej jako nowej operacji
        }
    }
    renderMatched();
    renderRejected();
    renderUnmatched();
    refreshFillState();
}

// Odrzucone dopasowanie zapisane jako nowa operacja: faktura trafia do niedopasowanych z włączonym dopisaniem
function rejectedToUnmatched(m) {
    m.state = 'gone';
    const slot = m.addSlot ?? m.latentAddId; // dopasowane automatycznie mają tylko latentAddId
    if (slot !== undefined) addOn[slot] = true;
    unmatchedRecs.push({
        date: m.date, ksef: m.ksef, contractor: m.shortName, due: m.due, paid: m.paid, amount: m.amount,
        reason: 'Dopasowanie odrzucone', pdf: m.pdf, nearOps: m.nearOps, nearId: m.nearId, hasExact: m.hasExact,
        latentAddId: slot, addId: slot, canFuel: true, canInni: true, rejected: true,
    });
    renderMatched();
    renderRejected();
    renderUnmatched();
    refreshFillState();
}

// Czerwony X w tabeli dopasowanych: odrzucenie dopasowania (po potwierdzeniu faktura trafia do odrzuconych)
async function rejectMatch(i) {
    if (!(await askConfirm('Czy chcesz odrzucić to dopasowanie i przenieść fakturę do odrzuconych?', 'Tak', 'Nie'))) return;
    matchedRecs[i].state = 'rejected';
    matchOn[i] = false;
    renderMatched();
    renderRejected();
    refreshFillState();
}

function rejectButton(i) {
    const b = document.createElement('button');
    b.className = 'reject-btn';
    b.textContent = '✕';
    b.title = 'Odrzuć dopasowanie';
    b.setAttribute('aria-label', 'Odrzuć dopasowanie');
    b.onclick = () => rejectMatch(i);
    return b;
}

// ---- Odrzucone dopasowane: układ jak „Już w ewidencji” + przycisk wyboru operacji ----
function renderRejected() {
    const tbody = $('t-rej');
    tbody.replaceChildren();
    const rows = matchedRecs.filter(r => r.state === 'rejected');
    $('c-rej').textContent = 'Liczba rekordów: ' + rows.length;
    $('s-rej').textContent = rows.length;
    if (!rows.length) {
        const td = tbody.insertRow().insertCell();
        td.colSpan = 6;
        td.className = 'empty';
        td.textContent = 'Brak rekordów';
        return;
    }
    for (const r of rows) {
        const tr = tbody.insertRow();
        const pick = document.createElement('button');
        pick.className = 'ghost pdf-btn';
        pick.textContent = 'Wybierz';
        pick.title = 'Wybierz operację z listy potencjalnych operacji';
        pick.onclick = () => openNearModal(r);
        tr.insertCell().appendChild(pick);
        for (const k of ['pdf', 'date', 'ksef', 'contractor', 'amount']) {
            const td = tr.insertCell();
            if (k === 'pdf') { td.appendChild(pdfButton(r)); continue; }
            td.textContent = r[k] ?? '';
            if (k === 'amount') td.className = 'num';
        }
    }
}

// Cofnięcie ręcznego dopasowania: faktura wraca do niedopasowanych
async function unmatchManual(planId) {
    if (!(await askConfirm('Czy chcesz przenieść fakturę z powrotem do niedopasowanych?', 'Tak', 'Nie'))) return;
    const res = await api.manualUnmatch(planId);
    if (!res.ok) return showMsg('Błąd: ' + res.error);
    const m = matchedRecs[planId];
    m.state = 'gone';
    matchOn[planId] = false;
    const rec = m.fromRec;
    delete rec.movedTo;
    if (rec.addId !== undefined) addOn[rec.addId] = rec.prevAdd ?? true;
    renderMatched();
    renderRejected();
    renderUnmatched();
    refreshFillState();
}

// ---- Lista dopasowanych: czerwony X odrzuca dopasowanie ----
// Data z XML w kolumnie G/H: do pustej komórki wpisujemy ją sami; gdy w ewidencji coś już jest i się różni,
// użytkownik przełącza między wartością z ewidencji (domyślnie) a wartością z faktury (wyróżniona)
function dateStatusCell(td, p, id, col) {
    const c = p[col];
    if (c.status === 'same') {
        td.textContent = 'już jest';
        td.className = 'same';
    } else if (c.status === 'diff' && (!c.alt || (paidInfo && p.paidBoth))) {
        td.textContent = 'już jest, ale się różnią'; // opłacona pozycja: tylko informacja
        td.className = 'same';
    } else if (c.status === 'diff') {
        const key = id + ':' + col;
        const group = document.createElement('span');
        group.className = 'seg-group';
        const mk = (text, title, fromInvoice) => {
            const s = document.createElement('span');
            s.className = 'seg' + (fromInvoice ? ' inv' : '');
            s.textContent = text;
            s.setAttribute('aria-label', title);
            s.addEventListener('mouseenter', e => showTip(fromInvoice ? 'FAKTURA' : 'EWIDENCJA', e));
            s.addEventListener('mousemove', moveTip);
            s.addEventListener('mouseleave', hideTip);
            s.onclick = () => {
                if (fromInvoice) pickInv.add(key); else pickInv.delete(key);
                paint();
                refreshFillState();
            };
            return s;
        };
        const ledgerSeg = mk(c.old, 'Wartość z ewidencji (zostaje bez zmian)', false);
        const invoiceSeg = mk(c.alt.text + (c.alt.auto ? ' (auto)' : ''), 'Wartość z faktury (zastąpi tę z ewidencji)', true);
        const paint = () => {
            const inv = pickInv.has(key);
            ledgerSeg.classList.toggle('on', !inv);
            invoiceSeg.classList.toggle('on', inv);
        };
        paint();
        group.append(ledgerSeg, invoiceSeg);
        td.append(group);
    } else if (c.status === 'new') {
        td.textContent = c.new;
        if (c.auto) {
            const auto = document.createElement('span');
            auto.className = 'same';
            auto.textContent = ' (auto)';
            td.append(auto);
        }
    }
}

function renderMatched() {
    const tbody = $('t-ok');
    dateCells = [];
    tbody.replaceChildren();
    const rows = matchedRecs.map((r, i) => ({ r, i })).filter(x => x.r.state === 'matched');
    if (!rows.length) {
        const td = tbody.insertRow().insertCell();
        td.colSpan = 11;
        td.className = 'empty';
        td.textContent = 'Brak rekordów';
        return;
    }
    rows.forEach(({ r, i }) => {
        const tr = tbody.insertRow();
        tr.dataset.idx = i;
        tr.insertCell().appendChild(rejectButton(i));
        for (const k of ['pdf', 'date', 'lp', 'ksef', 'contractor', 'firma', 'gTerm', 'hPaid', 'amount', 'uwagi']) {
            const td = tr.insertCell();
            if (k === 'pdf') {
                td.appendChild(pdfButton(r));
                if (r.manual) td.append(manualMarker(i));
                else if (r.restored) td.append(restoredMarker(r));
                continue;
            }
            if (k === 'gTerm' || k === 'hPaid') {
                const col = k === 'gTerm' ? 'g' : 'h';
                dateCells.push({ td, i, col });
                dateStatusCell(td, fullPlan[i], i, col);
                continue;
            }
            td.textContent = r[k] ?? '';
            if (k === 'amount') td.className = 'num';
        }
    });
}

// Komórka edytowalna jak w Excelu: dwuklik otwiera edycję, Enter lub kliknięcie poza komórką zapisuje, Esc anuluje.
// store[id] trzyma ręczną wartość ('' = brak, wtedy pokazujemy base).
function makeEditable(td, store, id, base, title) {
    const show = () => {
        td.textContent = store[id] || base;
    };
    td.classList.add('editable');
    td.title = title;
    show();
    td.ondblclick = () => {
        if (td.querySelector('input')) return;
        const cs = getComputedStyle(td);
        const startW = td.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'cell-edit';
        input.value = store[id] || base;
        input.style.minWidth = startW + 'px';
        const fit = () => { input.size = Math.max(10, input.value.length + 1); };
        fit();
        let done = false;
        const finish = save => {
            if (done) return;
            done = true;
            if (save) {
                const v = input.value.trim();
                store[id] = v && v !== base ? v : '';
            }
            show();
        };
        input.oninput = fit;
        input.onblur = () => finish(true);
        input.onkeydown = e => {
            if (e.key === 'Enter') finish(true);
            else if (e.key === 'Escape') finish(false);
        };
        td.replaceChildren(input);
        input.focus();
        input.select();
    };
}

// ---- Lista niezmatchowanych: przełącznik tylko dla faktur bez matchu (do dopisania) ----
function renderUnmatched() {
    const unmatched = unmatchedRecs.filter(r => r.movedTo === undefined);
    const tbody = $('t-bad');
    tbody.replaceChildren();
    if (!unmatched.length) {
        const td = tbody.insertRow().insertCell();
        td.colSpan = 13;
        td.className = 'empty';
        td.textContent = 'Brak rekordów';
        return;
    }
    for (const r of unmatched) {
        const tr = tbody.insertRow();
        const first = tr.insertCell();
        if (r.addId !== undefined) {
            tr.classList.toggle('off', !addOn[r.addId]);
            first.appendChild(makeSwitch('Dopisz tę fakturę jako nową operację w ewidencji', on => {
                addOn[r.addId] = on;
                tr.classList.toggle('off', !on);
                refreshFillState();
            }, addOn[r.addId]));
        } else if (r.alreadyIn) {
            first.textContent = 'już w ewidencji';
            first.className = 'same';
            first.title = 'Numer KSEF tej faktury występuje już w kolumnie „nr FV” ewidencji';
        }
        const kindBoxes = {};
        for (const k of ['pdf', 'date', 'zl', 'ksef', 'contractor', 'due', 'paid', 'amount', 'fuel', 'inni', 'uwagi', 'reason']) {
            const td = tr.insertCell();
            if (k === 'pdf') {
                td.appendChild(pdfButton(r));
                const near = nearWarning(r);
                if (near) td.append(near);
                continue;
            }
            if (k === 'fuel' || k === 'inni') {
                if (r.canFuel) {
                    const cb = document.createElement('input');
                    cb.type = 'checkbox';
                    cb.checked = fuelOn[r.addId] === k;
                    cb.title = k === 'fuel'
                        ? 'Faktura paliwowa: netto, brutto i VAT trafią do kolumn S, T, U zamiast P, Q, R'
                        : 'Inni robią zakupy: netto i VAT trafią do kolumn X, Y (bez brutto)';
                    kindBoxes[k] = cb;
                    cb.onchange = () => {
                        // paliwo i „inni” wykluczają się wzajemnie
                        if (cb.checked) for (const o of Object.keys(kindBoxes)) if (o !== k) kindBoxes[o].checked = false;
                        fuelOn[r.addId] = cb.checked ? k : '';
                        refreshFillState();
                    };
                    td.appendChild(cb);
                }
                continue;
            }
            if (k === 'contractor' && r.addId !== undefined) {
                makeEditable(td, eEdit, r.addId, r.contractor, 'Kliknij dwukrotnie, aby edytować nazwę firmy (kolumna E)');
                continue;
            }
            if (k === 'zl' || k === 'uwagi') {
                if (r.addId !== undefined) {
                    const isZl = k === 'zl';
                    makeEditable(td, isZl ? zlEdit : noteEdit, r.addId, '',
                        isZl ? 'Kliknij dwukrotnie, aby wpisać ZL (kolumna D)' : 'Kliknij dwukrotnie, aby wpisać uwagi (kolumna Z)');
                }
                continue;
            }
            td.textContent = r[k] ?? '';
            if (k === 'amount') td.className = 'num';
        }
    }
}

// Widok komórki planu z uwzględnieniem wyboru daty z faktury zamiast tej z ewidencji (G/H)
function cellView(id, key, c) {
    if (c.status === 'diff' && c.alt && pickInv.has(id + ':' + key)) {
        return { old: c.old, new: c.alt.text, changed: true, auto: c.alt.auto };
    }
    return c;
}

// Skuteczny plan: tylko włączone operacje i włączone komórki
function effectivePlan() {
    const out = [];
    fullPlan.forEach((p, id) => {
        if (!matchOn[id]) return;
        const cells = CELLS.filter(c => cellView(id, c, p[c]).changed && !cellOff.has(id + ':' + c));
        if (cells.length) out.push({ id, p, cells });
    });
    return out;
}

// Skuteczne nowe operacje: włączone, z co najmniej jedną włączoną komórką.
// Każda dostaje kolejny wolny wiersz w swoim arkuszu (slot = null, gdy wolnych wierszy zabrakło).
function effectiveAdds() {
    const pools = new Map();
    const out = [];
    additions.forEach((a, id) => {
        if (!addOn[id]) return;
        const inni = kindOf(a, id) === 'inni';
        const cells = ADD_CELLS.filter(c => (c !== 'f' || a.f) && (c !== 'g' || a.g) && (c !== 'h' || a.h) &&
            (c !== 'd' || zlEdit[id]) && (c !== 'z' || noteEdit[id]) && !(inni && c === 'gross') &&
            !(c === 'net' && a.amount === null) && !(c === 'vat' && a.vat === null) &&
            !addCellOff.has(id + ':' + c));
        if (!cells.length) return;
        if (!pools.has(a.sheet)) pools.set(a.sheet, [...(freeRows[a.sheet] || [])]);
        out.push({ id, a, cells, slot: pools.get(a.sheet).shift() || null });
    });
    return out;
}

// Uzupełnianie ewidencji jest możliwe tylko wtedy, gdy nie ma odrzuconych dopasowań i jest co zapisać
let fillTip = ''; // podpowiedź przy kursorze nad nieaktywnym przyciskiem (puste = brak)
function setFillEnabled(nothingToSave) {
    const hasRejected = matchedRecs.some(r => r.state === 'rejected');
    $('fill').disabled = nothingToSave || hasRejected;
    fillTip = hasRejected ? 'Najpierw rozpatrz tabelę „Odrzucone dopasowane”: przywróć faktury lub zapisz je jako nowe operacje' : '';
    if (!fillTip) hideTip();
}
$('fill-wrap').addEventListener('mouseenter', e => { if (fillTip) showTip(fillTip, e); });
$('fill-wrap').addEventListener('mousemove', e => { if (fillTip) moveTip(e); });
$('fill-wrap').addEventListener('mouseleave', hideTip);

function refreshFillState() {
    const activeIds = fullPlan.map((_, i) => i).filter(i => matchedRecs[i] && matchedRecs[i].state === 'matched');
    const matchedCount = activeIds.length;
    const eff = effectivePlan();
    const newCount = addOn.filter(Boolean).length;
    const badCount = unmatchedRecs.filter(r => r.movedTo === undefined).length;
    $('c-ok').textContent = `Liczba rekordów: ${matchedCount}`;
    $('s-ok').textContent = matchedCount;
    $('c-bad').textContent = 'Liczba rekordów: ' + badCount;
    $('s-bad').textContent = badCount;
    setFillEnabled(eff.length === 0 && effectiveAdds().length === 0);
    $('fill-info').textContent = matchedCount === 0 ? ''
        : activeIds.every(i => !fullPlan[i].hasChanges) && eff.length === 0 ? 'Ewidencja jest już uzupełniona – brak zmian do zapisania.'
            : `Do zmiany: ${eff.length} z ${matchedCount} operacji.`;
    $('new-info').textContent = `Nowych operacji: ${newCount}`;
}

// ---- Uzupełnianie ewidencji: podgląd zmian i zgoda ----
function diffCell(tr, id, key, c) {
    const td = tr.insertCell();
    if (!c.changed) {
        td.textContent = c.old === '' ? '—' : c.old;
        td.className = 'same';
        return;
    }
    td.className = 'toggle';
    td.title = 'Kliknij, aby włączyć/wyłączyć tę zmianę';
    td.classList.toggle('skip', cellOff.has(id + ':' + key));
    const o = document.createElement('span');
    o.className = 'old';
    o.textContent = c.old === '' ? '(puste)' : c.old;
    const n = document.createElement('span');
    n.className = 'new';
    n.textContent = c.new;
    td.append(o, ' → ', n);
    if (c.auto) { // termin wzięty z daty faktycznej zapłaty
        const auto = document.createElement('span');
        auto.className = 'same';
        auto.textContent = ' (auto)';
        td.append(auto);
    }
    td.onclick = () => {
        const k = id + ':' + key;
        if (cellOff.has(k)) cellOff.delete(k); else cellOff.add(k);
        td.classList.toggle('skip', cellOff.has(k));
        updateModalSummary();
    };
}

function updateModalSummary() {
    const eff = effectivePlan();
    const adds = effectiveAdds();
    const missing = adds.filter(e => !e.slot).length;
    const cells = eff.reduce((n, e) => n + e.cells.length, 0);
    const sheets = [...new Set([...eff.map(e => e.p.sheet), ...adds.map(e => e.a.sheet)])];
    let text = `Zostanie zmienionych ${cells} komórek w ${eff.length} istniejących operacjach` +
        ` i dopisanych ${adds.length} nowych operacji (arkusze: ${sheets.join(', ') || '—'}). ` +
        'Kliknij komórkę, aby ją wyłączyć (niebieska = pominięta).';
    if (missing) {
        text += ` UWAGA: brakuje wolnych wierszy dla ${missing} nowych operacji – wyłącz je, aby zapisać.`;
    }
    $('m-summary').textContent = text;
    $('m-summary').classList.toggle('error', missing > 0);
    $('m-ok').disabled = !($('m-ack').checked && (eff.length > 0 || adds.length > 0) && missing === 0);
    setFillEnabled(eff.length === 0 && adds.length === 0);
}

// Podgląd nowych operacji: numery wierszy zależą od aktualnie włączonych pozycji
function renderNewOps() {
    const body = $('m-new-body');
    body.replaceChildren();
    const slots = new Map(effectiveAdds().map(e => [e.id, e.slot]));
    additions.forEach((a, id) => {
        if (!addOn[id]) return;
        const tr = body.insertRow();
        const slot = slots.get(id);
        tr.insertCell().textContent = a.sheet;
        const lpCell = tr.insertCell();
        if (slots.has(id) && !slot) {
            lpCell.textContent = 'brak';
            lpCell.title = 'Brak wolnego wiersza w arkuszu';
            lpCell.className = 'error-text';
        } else {
            lpCell.textContent = slot ? slot.lp : '—';
        }
        tr.insertCell().appendChild(pdfButton(a));
        const isFuel = isFuelAdd(a, id);
        const comma = s => (s === null ? null : s.replace('.', ','));
        const value = {
            b: a.b, c: a.c, d: zlEdit[id] || '', e: eEdit[id] || a.e, f: a.f ? a.f.text : '', g: a.g ? a.g.text : '', h: a.h ? a.h.text : '', z: noteEdit[id] || '',
            net: comma(a.amount), gross: comma(a.gross), vat: comma(a.vat),
        };
        // kolumna podglądu -> klucz komórki; każda komórka kwoty włącza się/wyłącza osobno
        const colKey = { b: 'b', c: 'c', d: 'd', e: 'e', f: 'f', g: 'g', h: 'h', z: 'z', P: 'net', S: 'net', X: 'net', Q: 'gross', T: 'gross', R: 'vat', U: 'vat', Y: 'vat' };
        const kind = kindOf(a, id);
        const activeCols = kind === 'fuel' ? ['S', 'T', 'U'] : kind === 'inni' ? ['X', 'Y'] : [a.amountCol, a.grossCol, a.vatCol];
        for (const col of ['e', 'verify', 'b', 'c', 'd', 'f', 'g', 'h', 'P', 'Q', 'R', 'S', 'T', 'U', 'X', 'Y', 'z']) {
            if (col === 'verify') {
                const vt = tr.insertCell();
                if (a.verify.ok) {
                    vt.textContent = '✓';
                    vt.className = 'verify-ok';
                    vt.title = 'Suma netto i VAT z pliku XML zgadza się z kwotą brutto z listy';
                } else {
                    vt.textContent = `✗ (${a.verify.text})`;
                    vt.className = 'verify-bad';
                    vt.title = a.verify.text;
                }
                continue;
            }
            const td = tr.insertCell();
            const key = colKey[col];
            if (AMOUNT_KEYS.includes(key)) {
                if (!activeCols.includes(col)) {
                    td.textContent = '—';
                    td.className = 'same';
                    continue;
                }
                if (value[key] === null) {
                    td.textContent = '— (brak XML)';
                    td.className = 'verify-bad';
                    continue;
                }
            }
            if (key === 'f' && !a.f) {
                td.textContent = '— (brak daty na liście)';
                td.className = 'same';
                continue;
            }
            if ((key === 'd' || key === 'g' || key === 'h' || key === 'z') && !value[key]) {
                td.textContent = '—';
                td.className = 'same';
                continue;
            }
            const k = id + ':' + key;
            td.className = 'toggle';
            td.title = 'Kliknij, aby włączyć/wyłączyć tę zmianę';
            td.classList.toggle('skip', addCellOff.has(k));
            const o = document.createElement('span');
            o.className = 'old';
            o.textContent = '(puste)';
            const n = document.createElement('span');
            n.className = 'new';
            n.textContent = value[key];
            td.append(o, ' → ', n);
            if (key === 'g' && a.g.auto) { // termin wzięty z daty faktycznej zapłaty
                const auto = document.createElement('span');
                auto.className = 'same';
                auto.textContent = ' (auto)';
                td.append(auto);
            }
            td.onclick = () => {
                if (addCellOff.has(k)) addCellOff.delete(k); else addCellOff.add(k);
                renderNewOps();
                updateModalSummary();
            };
        }
    });
}

$('fill').onclick = () => {
    const body = $('m-body');
    body.replaceChildren();
    // w podglądzie wszystkie włączone operacje; wyłączone komórki są niebieskie
    let changeRows = 0;
    fullPlan.forEach((p, id) => {
        if (!matchOn[id] || !CELLS.some(c => cellView(id, c, p[c]).changed)) return;
        changeRows++;
        const tr = body.insertRow();
        tr.insertCell().textContent = p.sheet;
        tr.insertCell().textContent = p.lp;
        tr.insertCell().appendChild(pdfButton(p));
        tr.insertCell().textContent = p.firma ?? '';
        diffCell(tr, id, 'b', p.b);
        diffCell(tr, id, 'c', p.c);
        diffCell(tr, id, 'f', p.f);
        diffCell(tr, id, 'g', cellView(id, 'g', p.g));
        diffCell(tr, id, 'h', cellView(id, 'h', p.h));
    });
    $('m-changes-wrap').classList.toggle('hidden', changeRows === 0);
    renderNewOps();
    $('m-new').classList.toggle('hidden', !addOn.some(Boolean));
    $('m-ack').checked = false;
    updateModalSummary();
    $('modal').classList.remove('hidden');
};

$('m-ack').onchange = updateModalSummary;
$('m-cancel').onclick = () => $('modal').classList.add('hidden');
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') $('modal').classList.add('hidden');
});

$('m-ok').onclick = async () => {
    const selection = {
        changes: effectivePlan().map(e => ({ id: e.id, cells: e.cells, over: e.cells.filter(c => pickInv.has(e.id + ':' + c)) })),
        adds: effectiveAdds().map(e => ({ id: e.id, cells: e.cells, fuel: kindOf(e.a, e.id) === 'fuel', kind: kindOf(e.a, e.id), e: eEdit[e.id] || '', zl: zlEdit[e.id] || '', uwagi: noteEdit[e.id] || '' })),
    };
    $('m-ok').disabled = true;
    $('m-ok').textContent = 'Zapisuję…';
    const r = await api.apply(selection);
    $('m-ok').textContent = 'Zapisz zmiany w Excelu';
    $('modal').classList.add('hidden');
    if (!r.ok) return showMsg('Błąd zapisu: ' + r.error);
    fullPlan = [];
    matchOn = [];
    cellOff = new Set();
    additions = [];
    freeRows = {};
    addOn = [];
    addCellOff = new Set();
    $('fill').disabled = true;
    $('fill-info').textContent = '';
    $('new-info').textContent = '';
    showMsg(`Zapisano: zmiany w ${r.changedRecords} wierszach, dopisano ${r.addedRecords} nowych operacji. ` +
        `Kopia zapasowa: ${r.backup}`, true);
};

$('open-backups').onclick = () => api.openBackups();

// Plik ewidencji zmienił się po dopasowaniu: wyniki są nieaktualne
api.onLedgerChanged(() => {
    if ($('stats').classList.contains('hidden')) return;
    showMsg('Plik ewidencji został zmodyfikowany po wykonaniu dopasowania. Wyniki są nieaktualne – nie zapiszą się do pliku. Kliknij „Dopasuj” ponownie, aby zacząć od nowa.');
});

// Plik ewidencji został otwarty (np. w Excelu) już po dopasowaniu: zapis się nie uda, dopóki go nie zamkniesz
api.onLedgerOpen(() => {
    if ($('stats').classList.contains('hidden')) return;
    showMsg('Plik ewidencji został otwarty (prawdopodobnie w Excelu). Zamknij go przed zapisem zmian, bo inaczej zapis się nie uda.');
});

// ---- Wyczyść wszystko: powrót do stanu początkowego ----
$('reset').onclick = async () => {
    if (!(await confirmDiscard())) return;
    await api.reset();
    paths.led = null;
    $('f-led').textContent = 'Nie wybrano pliku';
    $('p-led').classList.remove('set');
    $('d-led').classList.add('hidden');
    clearSourcePaths();
    $('run').disabled = true;
    $('run').textContent = 'Dopasuj';
    clearMsgs();
    $('stats').classList.add('hidden');
    for (const id of ['s-total', 's-ok', 's-rej', 's-bad', 's-already']) $(id).textContent = '0';
    $('t-ok').replaceChildren();
    $('t-already').replaceChildren();
    $('c-already').textContent = 'Liczba rekordów: 0';
    $('t-bad').replaceChildren();
    $('t-rej').replaceChildren();
    $('c-rej').textContent = 'Liczba rekordów: 0';
    $('c-ok').textContent = 'Liczba rekordów: 0';
    $('c-bad').textContent = 'Liczba rekordów: 0';
    fullPlan = [];
    matchOn = [];
    cellOff = new Set();
    additions = [];
    freeRows = {};
    addOn = [];
    addCellOff = new Set();
    $('fill').disabled = true;
    fillTip = '';
    $('fill-info').textContent = '';
    $('new-info').textContent = '';
    matchedRecs = [];
    unmatchedRecs = [];
    $('m-body').replaceChildren();
    $('m-new-body').replaceChildren();
    $('m-ack').checked = false;
    $('modal').classList.add('hidden');
};
