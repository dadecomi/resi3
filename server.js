require('dotenv').config();
const path = require('path');
const fs = require('fs');
const express = require('express');
const session = require('express-session');
const multer = require('multer');
const nodemailer = require('nodemailer');
const sqlite = require('better-sqlite3');
const { v4: uuidv4 } = require('uuid');
const sanitize = require('sanitize-filename');
const puppeteer = require('puppeteer');

const app = express();
const PORT = process.env.PORT || 3000;

// Ensure data folders
const DATA_DIR = path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const PDF_DIR = path.join(__dirname, 'pdfs');
for (const d of [DATA_DIR, UPLOAD_DIR, PDF_DIR]) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }

// View engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Static files
app.use('/public', express.static(path.join(__dirname, 'public')));

// Body parsing
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.json({ limit: '50mb' }));

// Sessions (for admin login)
app.use(session({
  secret: 'resi-session-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 8 } // 8 hours
}));

// Database init
const db = sqlite(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_number TEXT UNIQUE,
  created_at TEXT,
  destination_code TEXT,
  destination_name TEXT,
  reason TEXT,
  notes TEXT,
  contact_name TEXT,
  contact_email TEXT,
  status TEXT,
  pdf_filename TEXT
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER,
  product TEXT,
  quantity TEXT,
  unit TEXT,
  row_notes TEXT
);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER,
  filename TEXT,
  path TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER,
  author TEXT, -- 'admin' o 'submitter'
  body TEXT,
  created_at TEXT
);
`);

// Multer setup for image uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const folder = path.join(UPLOAD_DIR, uuidv4());
    fs.mkdirSync(folder, { recursive: true });
    req._uploadFolder = folder; // Remember for later
    cb(null, folder);
  },
  filename: function (req, file, cb) {
    const safe = Date.now() + "-" + sanitize(file.originalname.replace(/\s+/g, '_'));
    cb(null, safe);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024, files: 10 }, // 10MB x 10 files
  fileFilter: (req, file, cb) => {
    const ok = ['image/jpeg','image/png','image/webp','image/gif','image/jpg'].includes(file.mimetype);
    cb(ok ? null : new Error('Formato file non supportato'), ok);
  }
});

// SMTP transporter
const smtp = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: parseInt(process.env.SMTP_PORT || '587', 10),
  secure: (process.env.SMTP_SECURE || 'false') === 'true',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  }
});

function ensureAuth(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  return res.redirect('/admin/login');
}

// Helpers
function formatTicketNumber(id) {
  const now = new Date();
  const yyyy = now.getFullYear();
  const num = String(id).padStart(6, '0');
  return `R-${yyyy}-${num}`;
}

async function generatePdf(ticketId) {
  // Load ticket info
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(ticketId);
  const items = db.prepare('SELECT * FROM items WHERE ticket_id = ?').all(ticketId);
  const photos = db.prepare('SELECT * FROM photos WHERE ticket_id = ?').all(ticketId);

  // Convert photos to data URLs
  const photosData = photos.map(p => {
    try {
      const b = fs.readFileSync(p.path);
      const ext = path.extname(p.filename).toLowerCase().replace('.', '');
      const mime = ext === 'jpg' ? 'jpeg' : ext;
      return `data:image/${mime};base64,${b.toString('base64')}`;
    } catch (e) {
      return null;
    }
  }).filter(Boolean);

  // Render EJS to HTML
  const html = await new Promise((resolve, reject) => {
    app.render('pdf_ticket', { ticket, items, photosData }, (err, str) => {
      if (err) reject(err);
      else resolve(str);
    });
  });

  // Launch headless Chromium via Puppeteer
  const browser = await puppeteer.launch({ args: ['--no-sandbox','--disable-setuid-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'networkidle0' });
    const pdfPath = path.join(PDF_DIR, `${ticket.ticket_number}.pdf`);
    await page.pdf({
      path: pdfPath,
      printBackground: true,
      format: 'A4',
      margin: { top: '14mm', right: '12mm', bottom: '14mm', left: '12mm' }
    });
    return pdfPath;
  } finally {
    await browser.close();
  }
}

// Routes
app.get('/', (req, res) => res.redirect('/resi/nuovo'));

app.get('/resi/nuovo', (req, res) => {
  res.render('submit', { error: null, values: {} });
});

app.post('/resi', upload.array('photos', 10), async (req, res) => {
  try {
    const { destination_code, destination_name, reason, notes, contact_name, contact_email } = req.body;
    const items = JSON.parse(req.body.items_json || '[]');

    if (!destination_code || !destination_name || !reason || !contact_email) {
      throw new Error('Compila tutti i campi obbligatori.');
    }
    if (!items.length) throw new Error('Inserisci almeno un prodotto.');

    const created_at = new Date().toISOString();
    const status = 'aperti traffico avvisato';

    // Create ticket (temporary number)
    const insert = db.prepare(`INSERT INTO tickets
      (ticket_number, created_at, destination_code, destination_name, reason, notes, contact_name, contact_email, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const info = insert.run('TMP', created_at, destination_code, destination_name, reason, notes || '', contact_name || '', contact_email, status);

    const ticketId = info.lastInsertRowid;

    // Generate final ticket number
    const ticket_number = formatTicketNumber(ticketId);
    db.prepare('UPDATE tickets SET ticket_number = ? WHERE id = ?').run(ticket_number, ticketId);

    // Save items
    const insItem = db.prepare('INSERT INTO items (ticket_id, product, quantity, unit, row_notes) VALUES (?, ?, ?, ?, ?)');
    items.forEach(it => insItem.run(ticketId, it.product || '', it.quantity || '', it.unit || '', it.row_notes || ''));

    // Save photos
    const insPhoto = db.prepare('INSERT INTO photos (ticket_id, filename, path) VALUES (?, ?, ?)');
    (req.files || []).forEach(f => insPhoto.run(ticketId, f.filename, f.path));

    // Generate PDF
    const pdfPath = await generatePdf(ticketId);
    const pdfFilename = path.basename(pdfPath);
    db.prepare('UPDATE tickets SET pdf_filename = ? WHERE id = ?').run(pdfFilename, ticketId);

    // Send email with PDF
    const toEmail = process.env.TO_EMAIL || 'web.cominetti@icloud.com';
    const fromEmail = process.env.FROM_EMAIL || 'no-reply@example.com';

    const emailText = `Nuovo ticket reso ${ticket_number}
Destinazione: ${destination_code} - ${destination_name}
Motivazione: ${reason}
Prodotti: ${items.length} riga/e
`;

    await smtp.sendMail({
      from: fromEmail,
      to: toEmail,
      cc: contact_email,
      subject: `Nuovo ticket reso ${ticket_number}`,
      text: emailText,
      attachments: [
        {
          filename: pdfFilename,
          path: pdfPath
        }
      ]
    });

    res.render('success', { ticket_number });
  } catch (err) {
    console.error(err);
    res.status(400).render('submit', { error: err.message || 'Errore durante l\'invio.', values: req.body });
  }
});

// Admin auth
app.get('/admin/login', (req, res) => {
  res.render('admin_login', { error: null });
});
app.post('/admin/login', (req, res) => {
  const { username, password } = req.body;
  const u = process.env.ADMIN_USER || 'resilombardia';
  const p = process.env.ADMIN_PASS || 'RESI1234';
  if (username === u && password === p) {
    req.session.isAdmin = true;
    res.redirect('/admin');
  } else {
    res.render('admin_login', { error: 'Credenziali non valide.' });
  }
});
app.get('/admin/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/admin/login'));
});

// Admin dashboard
app.get('/admin', ensureAuth, (req, res) => {
  const q = (req.query.q || '').trim();
  const status = (req.query.status || '').trim();

  let rows;
  if (q && status) {
    rows = db.prepare('SELECT * FROM tickets WHERE ticket_number LIKE ? AND status = ? ORDER BY id DESC').all(`%${q}%`, status);
  } else if (q) {
    rows = db.prepare('SELECT * FROM tickets WHERE ticket_number LIKE ? ORDER BY id DESC').all(`%${q}%`);
  } else if (status) {
    rows = db.prepare('SELECT * FROM tickets WHERE status = ? ORDER BY id DESC').all(status);
  } else {
    rows = db.prepare('SELECT * FROM tickets ORDER BY id DESC').all();
  }

  const statuses = ['aperti traffico avvisato','in elaborazione','chiusi o merce rientrata'];

  res.render('admin_dashboard', { rows, statuses, q, status });
});

app.get('/admin/ticket/:id', ensureAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
  if (!ticket) return res.status(404).send('Ticket non trovato.');
  const items = db.prepare('SELECT * FROM items WHERE ticket_id = ?').all(id);
  const photos = db.prepare('SELECT * FROM photos WHERE ticket_id = ?').all(id);
  const messages = db.prepare('SELECT * FROM messages WHERE ticket_id = ? ORDER BY id DESC').all(id);
  const statuses = ['aperti traffico avvisato','in elaborazione','chiusi o merce rientrata'];
  res.render('admin_ticket', { ticket, items, photos, messages, statuses });
});

app.post('/admin/ticket/:id/status', ensureAuth, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { status } = req.body;
  const statuses = ['aperti traffico avvisato','in elaborazione','chiusi o merce rientrata'];
  if (!statuses.includes(status)) return res.status(400).send('Stato non valido.');
  db.prepare('UPDATE tickets SET status = ? WHERE id = ?').run(status, id);
  res.redirect('/admin/ticket/' + id);
});

app.get('/admin/ticket/:id/pdf', ensureAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
  if (!ticket) return res.status(404).send('Ticket non trovato.');
  const pdfPath = await generatePdf(id);
  const filename = path.basename(pdfPath);
  res.download(pdfPath, filename);
});

app.post('/admin/ticket/:id/reply', ensureAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
  if (!ticket) return res.status(404).send('Ticket non trovato.');

  const { body } = req.body;
  if (!body || !body.trim()) return res.status(400).send('Messaggio vuoto.');

  db.prepare('INSERT INTO messages (ticket_id, author, body, created_at) VALUES (?, ?, ?, ?)')
    .run(id, 'admin', body.trim(), new Date().toISOString());

  try {
    await smtp.sendMail({
      from: process.env.FROM_EMAIL || 'no-reply@example.com',
      to: ticket.contact_email,
      subject: `Risposta ticket reso ${ticket.ticket_number}`,
      text: body
    });
  } catch (e) {
    console.error('Errore invio email risposta:', e);
  }

  res.redirect('/admin/ticket/' + id);
});

// Serve photos securely in admin
app.get('/admin/photo/:ticketId/:filename', ensureAuth, (req, res) => {
  const { ticketId, filename } = req.params;
  const photo = db.prepare('SELECT * FROM photos WHERE ticket_id = ? AND filename = ?').get(ticketId, filename);
  if (!photo) return res.status(404).send('Foto non trovata.');
  res.sendFile(photo.path);
});

// ---------------- Start server ----------------
app.listen(PORT, () => {
  console.log(`Server avviato su http://localhost:${PORT}`);
});
