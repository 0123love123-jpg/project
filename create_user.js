const axios = require('axios');

async function register() {
    try {
        console.log("⏳ กำลังสมัครสมาชิก...");
        const res = await axios.post('http://localhost:5000/api/register/customer', {
            name: "สมชาย ใจดี (ทดสอบ)",
            phone: "081-234-5678",
            email: "somchai@test.com",  // <--- อีเมลที่จะใช้ล็อกอิน
            password: "1234"             // <--- รหัสผ่านที่จะใช้ล็อกอิน
        });
        console.log("✅ ผลลัพธ์:", res.data);
    } catch (err) {
        console.error("❌ Error:", err.response ? err.response.data : err.message);
    }
}

register();