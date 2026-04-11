const express = require('express');
const { Pool } = require('pg');
const bodyParser = require('body-parser');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const nodemailer = require('nodemailer');
const http = require('http'); 
const { Server } = require('socket.io'); 
const bcrypt = require('bcrypt');
const axios = require('axios'); 
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;
const saltRounds = 10;

// ==========================================
// 🔑 1. Configs (LINE & Email)
// ==========================================
const LINE_ACCESS_TOKEN = 'k5jP2N8qySJM5HWmDnzCabcvFR+vwrsz+6wnB+eMphDXMZ088XJHOHkIt+x+OmR/wTnhKhmyvMnZewfxeVmPLNelEQR3pf4XJvSkVE1fm9iURFOVt7lMpnhkBQpZ4pZp0Mie/M+kRUdKNPKIu6tprwdB04t89/1O/w1cDnyilFU=';

const sendLineAlert = async (message) => {
    try {
        await axios.post('https://api.line.me/v2/bot/message/broadcast', {
            messages: [{ type: 'text', text: `📢 Jampa Home Alert!\n\n${message}` }]
        }, {
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${LINE_ACCESS_TOKEN}` }
        });
    } catch (error) { console.error("🔴 LINE Error:", error.message); }
};

const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: '0123love123@gmail.com', pass: 'gbrx ynmd xxhq epby' }
});

const sendEmailNotification = async (recipientEmail, subject, message) => {
    if (!recipientEmail) return; 
    const mailOptions = {
        from: '"Jampa Home Service" <0123love123@gmail.com>',
        to: recipientEmail, subject: subject,
        html: `<div style="font-family: 'Prompt', Arial; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
                <h2 style="color: #0d6efd;">Jampa Home Service</h2>
                <div style="font-size: 16px; color: #333;">${message}</div>
               </div>`
    };
    try { await transporter.sendMail(mailOptions); } catch (error) { console.error("Email Error:", error); }
};

// ==========================================
// ⚡ 2. Middleware & Database
// ==========================================
const server = http.createServer(app); 
const io = new Server(server, {
    cors: { origin: process.env.CORS_ORIGIN || "http://localhost:5173", methods: ["GET", "POST", "PUT", "DELETE"] }
});

app.use(cors({ origin: process.env.CORS_ORIGIN || "http://localhost:5173" }));
app.use(bodyParser.json());
app.use((req, res, next) => { req.io = io; next(); });

const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
app.use('/uploads', express.static(uploadDir));

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
});

pool.connect(async (err) => {
    if (err) console.error('❌ Database connect failed:', err.message);
    else {
        console.log('✅ Connected to PostgreSQL');
        // 🔥 [เพิ่ม] สั่งสร้างคอลัมน์อัตโนมัติ (แก้ปัญหา 100%)
        try {
            await pool.query("ALTER TABLE contractors ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION");
            await pool.query("ALTER TABLE contractors ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION");
            console.log("✅ GPS columns (lat/lng) verified.");
        } catch (e) { console.error("Schema fix error:", e.message); }
    }
});

const storage = multer.diskStorage({
    destination: (req, file, cb) => { cb(null, uploadDir); },
    filename: (req, file, cb) => { cb(null, 'img_' + Date.now() + path.extname(file.originalname)); }
});
const upload = multer({ storage: storage });

const createNotification = async (recipient_id, role, title, message) => {
    if (!recipient_id) return;
    try {
        await pool.query("INSERT INTO notifications (recipient_id, role, title, message, is_read, created_at) VALUES ($1, $2, $3, $4, false, NOW())", [recipient_id, role, title, message]);
    } catch (err) { console.error("❌ Notification Error:", err.message); }
};

// ==========================================
// 🚀 3. API ROUTES
// ==========================================

// --- 🔑 Authentication ---
app.post('/api/login', async (req, res) => {
    const { email, password, selectedRole } = req.body;
    try {
        if (selectedRole === 'user') {
            const resCust = await pool.query('SELECT * FROM customers WHERE email = $1', [email]);
            if (resCust.rows.length > 0) {
                if (resCust.rows[0].is_banned) return res.json({ success: false, message: '⛔ บัญชีถูกระงับการใช้งาน' });
                const match = await bcrypt.compare(password, resCust.rows[0].password);
                if (match) return res.json({ success: true, role: 'user', ...resCust.rows[0], customer_id: resCust.rows[0].id });
            }
        }
        if (selectedRole === 'contractor') {
            const resCont = await pool.query('SELECT * FROM contractors WHERE email = $1', [email]);
            if (resCont.rows.length > 0) {
                if (resCont.rows[0].is_banned) return res.json({ success: false, message: '⛔ บัญชีถูกระงับการใช้งาน' });
                const match = await bcrypt.compare(password, resCont.rows[0].password);
                if (match) return res.json({ success: true, role: 'contractor', ...resCont.rows[0], contractor_id: resCont.rows[0].id });
            }
        }
        const resAdmin = await pool.query('SELECT * FROM admins WHERE email = $1', [email]);
        if (resAdmin.rows.length > 0 && resAdmin.rows[0].password === password) {
            return res.json({ success: true, role: 'admin', ...resAdmin.rows[0] });
        }
        res.json({ success: false, message: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง' });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ✅ REGISTER CUSTOMER
app.post('/api/register-customer', async (req, res) => {
    const { name, email, password, phone } = req.body;
    try {
        const hashed = await bcrypt.hash(password, saltRounds);
        await pool.query("INSERT INTO customers (name, email, password, phone, is_banned) VALUES ($1, $2, $3, $4, false)", [name, email, hashed, phone]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ✅ REGISTER CONTRACTOR
app.post('/api/register-contractor', async (req, res) => {
    const { name, email, password, phone } = req.body;
    try {
        const hashed = await bcrypt.hash(password, saltRounds);
        await pool.query("INSERT INTO contractors (name, email, password, phone, is_verified, is_banned) VALUES ($1, $2, $3, $4, false, false)", [name, email, hashed, phone]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ✅ UPDATE PROFILE & LOCATION
app.put('/api/customers/:id/update', upload.single('profileImage'), async (req, res) => {
    const { name, phone } = req.body;
    const image = req.file ? req.file.filename : null;
    try {
        if (image) await pool.query("UPDATE customers SET name=$1, phone=$2, profile_image=$3 WHERE id=$4", [name, phone, image, req.params.id]);
        else await pool.query("UPDATE customers SET name=$1, phone=$2 WHERE id=$3", [name, phone, req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/contractors/:id/update', upload.single('profileImage'), async (req, res) => {
    const { name, phone } = req.body;
    const image = req.file ? req.file.filename : null;
    try {
        if (image) await pool.query("UPDATE contractors SET name=$1, phone=$2, profile_image=$3 WHERE id=$4", [name, phone, image, req.params.id]);
        else await pool.query("UPDATE contractors SET name=$1, phone=$2 WHERE id=$3", [name, phone, req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ✅ [เพิ่มใหม่!] อัปเดตพิกัดช่าง
app.put('/api/contractors/:id/location', async (req, res) => {
    const { lat, lng } = req.body;
    try {
        await pool.query("UPDATE contractors SET lat = $1, lng = $2 WHERE id = $3", [lat, lng, req.params.id]);
        res.json({ success: true });
    } catch (err) { 
        console.error("Location Update Error:", err.message);
        res.status(500).json({ success: false }); 
    }
});

// --- 🛠️ Jobs Management ---
app.post('/api/jobs', upload.single('jobImage'), async (req, res) => {
    const { customer_id, title, description, location, category, lat, lng } = req.body;
    const image = req.file ? req.file.filename : null;
    try {
        await pool.query('INSERT INTO jobs (customer_id, title, description, location, category, status, image, created_at, lat, lng) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8, $9)', [customer_id, title, description, location, category, 'pending', image, lat, lng]);
        req.io.emit('new_job_posted');
        sendLineAlert(`🛠 งานใหม่: ${title}\nสถานที่: ${location}`);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.get('/api/jobs-pending', async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM jobs WHERE status = 'pending' ORDER BY created_at DESC");
        res.json({ success: true, jobs: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.get('/api/jobs/:customerId', async (req, res) => {
    try {
        const sql = `SELECT j.*, c.name AS contractor_name, c.phone AS contractor_phone FROM jobs j LEFT JOIN contractors c ON j.contractor_id = c.id WHERE j.customer_id = $1 ORDER BY j.created_at DESC`;
        const result = await pool.query(sql, [req.params.customerId]);
        res.json({ success: true, jobs: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ✅ [แก้ไข!] ดึงเบอร์ลูกค้า (c.phone) มาด้วย เพื่อให้ช่างโทรหาได้
app.get('/api/my-jobs/:contractorId', async (req, res) => {
    try {
        const sql = `
            SELECT j.*, c.phone AS customer_phone, c.name AS customer_name 
            FROM jobs j 
            LEFT JOIN customers c ON j.customer_id = c.id 
            WHERE j.contractor_id = $1 
            ORDER BY j.created_at DESC
        `;
        const result = await pool.query(sql, [req.params.contractorId]);
        res.json({ success: true, jobs: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.post('/api/jobs/:jobId/apply', async (req, res) => {
    try {
        await pool.query("INSERT INTO job_applications (job_id, contractor_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [req.params.jobId, req.body.contractor_id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ✅ [แก้ไข!] ดึงรายชื่อช่างพร้อมพิกัดเพื่อคำนวณระยะทาง
app.get('/api/jobs/:jobId/candidates', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT c.id, c.name, c.phone, c.profile_image, c.is_verified, 
            c.lat as contractor_lat, c.lng as contractor_lng,
            CAST(COALESCE(c.average_rating, 0) AS FLOAT) as average_rating 
            FROM job_applications ja 
            JOIN contractors c ON ja.contractor_id = c.id 
            WHERE ja.job_id = $1`, [req.params.jobId]);
        res.json({ success: true, candidates: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/jobs/:jobId/select', async (req, res) => {
    const { contractor_id } = req.body;
    try {
        const result = await pool.query("UPDATE jobs SET status = 'accepted', contractor_id = $1 WHERE id = $2 RETURNING title, customer_id", [contractor_id, req.params.jobId]);
        if (result.rows.length > 0) {
            const job = result.rows[0];
            const contRes = await pool.query("SELECT email, name FROM contractors WHERE id = $1", [contractor_id]);
            if (contRes.rows.length > 0) {
                sendEmailNotification(contRes.rows[0].email, "🎉 งานใหม่!", `คุณได้รับเลือกทำงาน "${job.title}"`);
                sendLineAlert(`✅ งานถูกรับแล้ว!\nงาน: ${job.title}\nช่าง: ${contRes.rows[0].name}`);
            }
            req.io.emit('job_status_changed', { customerId: job.customer_id });
        }
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/jobs/:jobId/tracking', async (req, res) => {
    const { contractor_note, arrival_time } = req.body;
    try {
        const result = await pool.query("UPDATE jobs SET contractor_note = $1, arrival_time = $2 WHERE id = $3 RETURNING customer_id", [contractor_note, arrival_time, req.params.jobId]);
        if(result.rows.length > 0) req.io.emit('job_status_changed', { customerId: result.rows[0].customer_id });
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/jobs/:jobId/complete', async (req, res) => {
    try {
        const result = await pool.query("UPDATE jobs SET status = 'completed' WHERE id = $1 RETURNING customer_id, title", [req.params.jobId]);
        if (result.rows.length > 0) {
            req.io.emit('job_status_changed', { customerId: result.rows[0].customer_id });
            await createNotification(result.rows[0].customer_id, 'user', 'งานเสร็จแล้ว!', `งาน "${result.rows[0].title}" เสร็จสิ้นแล้ว`);
        }
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/jobs/:jobId/review', async (req, res) => {
    const { rating, review_text } = req.body;
    try {
        const jobResult = await pool.query("UPDATE jobs SET rating = $1, review_text = $2, status = 'completed' WHERE id = $3 RETURNING contractor_id, title", [rating, review_text, req.params.jobId]);
        if (jobResult.rows.length > 0 && jobResult.rows[0].contractor_id) {
            const cId = jobResult.rows[0].contractor_id;
            const stats = await pool.query("SELECT AVG(rating) as avg_rating, COUNT(rating) as total FROM jobs WHERE contractor_id = $1 AND rating IS NOT NULL", [cId]);
            await pool.query("UPDATE contractors SET average_rating = $1, review_count = $2 WHERE id = $3", [stats.rows[0].avg_rating, stats.rows[0].total, cId]);
        }
        req.io.emit('job_status_changed');
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ✅ [เพิ่มใหม่!] API ยกเลิกงาน (Cancellation)
app.put('/api/jobs/:id/cancel', async (req, res) => {
    const { role } = req.body; 
    try {
        if (role === 'user') {
            await pool.query("UPDATE jobs SET status = 'cancelled' WHERE id = $1", [req.params.id]);
            res.json({ success: true, message: "ยกเลิกงานเรียบร้อยแล้ว" });
        } 
        else if (role === 'contractor') {
            await pool.query("UPDATE jobs SET status = 'pending', contractor_id = NULL, contractor_note = NULL WHERE id = $1", [req.params.id]);
            req.io.emit('new_job_posted');
            res.json({ success: true, message: "ยกเลิกการรับงานแล้ว" });
        }
    } catch (err) { res.status(500).json({ success: false }); }
});

// --- 🖼️ Portfolio System ---
app.post('/api/contractors/:id/portfolio', upload.single('portfolioImage'), async (req, res) => {
    try {
        await pool.query("INSERT INTO contractor_portfolios (contractor_id, image, description) VALUES ($1, $2, $3)", [req.params.id, req.file?.filename, req.body.description]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// 🔥 [แก้ไขล่าสุด] ดึงงานที่เสร็จแล้ว "ทั้งหมด" พร้อมหมวดหมู่ และคะแนนดาว
app.get('/api/contractors/:id/portfolio', async (req, res) => {
    try {
        const sql = `
            SELECT id, image, description, created_at, 'manual' as type, NULL as category, NULL as rating 
            FROM contractor_portfolios 
            WHERE contractor_id = $1
            UNION ALL
            SELECT id, image, title as description, created_at, 'job' as type, category, rating 
            FROM jobs 
            WHERE contractor_id = $1 AND status = 'completed'
            ORDER BY created_at DESC
        `;
        const result = await pool.query(sql, [req.params.id]);
        res.json({ success: true, portfolio: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.delete('/api/portfolio/:id', async (req, res) => {
    try {
        await pool.query("DELETE FROM contractor_portfolios WHERE id = $1", [req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// --- 🛠️ Upload ID Card ---
app.put('/api/contractors/:id/id-card', upload.single('idCardImage'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ success: false });
        await pool.query("UPDATE contractors SET id_card_image = $1 WHERE id = $2", [req.file.filename, req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// --- 💬 Chat & Upload Image ---
app.post('/api/chat/upload', upload.single('chatImage'), (req, res) => {
    if (!req.file) return res.status(400).json({ success: false });
    res.json({ success: true, filename: req.file.filename });
});

app.get('/api/chat/:jobId', async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM messages WHERE job_id = $1 ORDER BY created_at ASC", [req.params.jobId]);
        res.json({ success: true, messages: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ==========================================
// 🚨 Report System (ระบบรายงานปัญหา)
// ==========================================
app.post('/api/reports', async (req, res) => {
    const { job_id, reporter_id, reporter_role, target_name, reason } = req.body;
    try {
        const sql = `INSERT INTO reports (job_id, reporter_id, reporter_role, target_name, reason, status) VALUES ($1, $2, $3, $4, $5, 'pending')`;
        await pool.query(sql, [job_id, reporter_id, reporter_role, target_name, reason]);
        sendLineAlert(`🚨 มีการรายงานปัญหาใหม่!\nคู่กรณี: ${target_name}\nสาเหตุ: ${reason}`);
        res.json({ success: true });
    } catch (err) { console.error("Report Error:", err); res.status(500).json({ success: false }); }
});

app.get('/api/admin/reports', async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM reports ORDER BY created_at DESC");
        res.json({ success: true, reports: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/admin/reports/:id/resolve', async (req, res) => {
    try {
        await pool.query("UPDATE reports SET status = 'resolved' WHERE id = $1", [req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.get('/api/notifications/:role/:id', async (req, res) => {
    try {
        const result = await pool.query("SELECT * FROM notifications WHERE role = $1 AND recipient_id = $2 ORDER BY created_at DESC", [req.params.role, req.params.id]);
        res.json({ success: true, notifications: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ==========================================
// 👮‍♂️ 5. Admin Management
// ==========================================
app.get('/api/admin/users', async (req, res) => {
    try {
        const customers = await pool.query("SELECT * FROM customers ORDER BY id DESC");
        const contractors = await pool.query("SELECT * FROM contractors ORDER BY id DESC");
        res.json({ success: true, customers: customers.rows, contractors: contractors.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/admin/update-user/:role/:id', async (req, res) => {
    const { role, id } = req.params;
    const { name, phone, password } = req.body;
    const table = role === 'contractor' ? 'contractors' : 'customers';
    try {
        if (password && password.trim() !== "") {
            const hashedPassword = await bcrypt.hash(password, saltRounds);
            await pool.query(`UPDATE ${table} SET name=$1, phone=$2, password=$3 WHERE id=$4`, [name, phone, hashedPassword, id]);
        } else {
            await pool.query(`UPDATE ${table} SET name=$1, phone=$2 WHERE id=$3`, [name, phone, id]);
        }
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/admin/approve-contractor/:id', async (req, res) => {
    try {
        await pool.query("UPDATE contractors SET is_verified = true WHERE id = $1", [req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/admin/ban-customer/:id', async (req, res) => {
    const { is_banned } = req.body;
    try {
        await pool.query("UPDATE customers SET is_banned = $1 WHERE id = $2", [is_banned, req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.put('/api/admin/ban-contractor/:id', async (req, res) => {
    const { is_banned } = req.body;
    try {
        await pool.query("UPDATE contractors SET is_banned = $1 WHERE id = $2", [is_banned, req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.delete('/api/admin/delete/:role/:id', async (req, res) => {
    const { role, id } = req.params;
    const table = role === 'contractor' ? 'contractors' : 'customers';
    try {
        await pool.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.get('/api/admin/jobs', async (req, res) => {
    try {
        const sql = `SELECT j.*, c.name as customer_name, ct.name as contractor_name FROM jobs j LEFT JOIN customers c ON j.customer_id = c.id LEFT JOIN contractors ct ON j.contractor_id = ct.id ORDER BY j.created_at DESC`;
        const result = await pool.query(sql);
        res.json({ success: true, jobs: result.rows });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ✅ [แก้ไขจุดนี้] รองรับการลบงาน (Delete Job) แบบ 100% ไม่ติด Error 500
app.delete('/api/admin/jobs/:id', async (req, res) => {
    let jobId = req.params.id;

    // 1. แก้ไขกรณี ID ติด format ผิดมา เช่น 21:1
    if (typeof jobId === 'string' && jobId.includes(':')) {
        jobId = jobId.split(':')[0];
    }

    try {
        // 2. ลบข้อมูลที่เชื่อมโยงก่อน (Foreign Keys) เพื่อไม่ให้ Error
        await pool.query("DELETE FROM messages WHERE job_id = $1", [jobId]);
        await pool.query("DELETE FROM job_applications WHERE job_id = $1", [jobId]);
        await pool.query("DELETE FROM reports WHERE job_id = $1", [jobId]);

        // 3. ลบงานจริง
        const result = await pool.query("DELETE FROM jobs WHERE id = $1", [jobId]);
        
        if (result.rowCount === 0) {
            return res.status(404).json({ success: false, message: "ไม่พบงานนี้" });
        }
        res.json({ success: true });
    } catch (err) { 
        console.error("Delete Job Error:", err.message);
        res.status(500).json({ success: false }); 
    }
});

// --- 🔐 OTP & Password Reset ---
app.post('/api/forgot-password-check', async (req, res) => {
    const { email } = req.body;
    try {
        const user = await pool.query("SELECT email FROM customers WHERE email = $1 UNION SELECT email FROM contractors WHERE email = $1", [email]);
        if (user.rows.length > 0) {
            const otp = Math.floor(1000 + Math.random() * 9000); 
            sendEmailNotification(email, '🔑 OTP', `รหัสของคุณคือ: <strong>${otp}</strong>`);
            res.json({ success: true, otp }); 
        } else res.json({ success: false, message: "ไม่พบอีเมลในระบบ" });
    } catch (err) { res.status(500).json({ success: false }); }
});

app.post('/api/reset-password-confirm', async (req, res) => {
    const { email, newPassword } = req.body;
    try {
        const hashed = await bcrypt.hash(newPassword, saltRounds);
        await pool.query("UPDATE customers SET password = $1 WHERE email = $2", [hashed, email]);
        await pool.query("UPDATE contractors SET password = $1 WHERE email = $2", [hashed, email]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ success: false }); }
});

// ==========================================
// 🚀 4. Socket.io Events (Real-time)
// ==========================================
io.on('connection', (socket) => {
    socket.on("join_chat", (jobId) => socket.join(`job_${jobId}`));
    socket.on("send_message", async (data) => {
        const { job_id, sender_id, sender_role, message, image } = data;
        try {
            await pool.query("INSERT INTO messages (job_id, sender_id, sender_role, message, image) VALUES ($1, $2, $3, $4, $5)", [job_id, sender_id, sender_role, message, image]);
            io.to(`job_${job_id}`).emit("receive_message", data);
            const role = sender_role === 'user' ? 'ลูกค้า' : 'ช่าง';
            sendLineAlert(image ? `🖼️ ${role} ส่งรูปภาพใหม่` : `💬 ${role}: ${message}`);
        } catch (err) { console.error("Chat Error:", err); }
    });
});
  
server.listen(PORT, () => console.log(`🚀 Jampa Home Server is running on port ${PORT}`));