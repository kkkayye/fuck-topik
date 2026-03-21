const puppeteer = require('puppeteer');

async function monitorNetwork() {
    console.log("=========================================");
    console.log("📡 启动 CDP 网络层监控 (免接管实体 Chrome 测试版)");
    console.log("=========================================\n");

    try {
        // 为了方便你直接运行测试，我们这里直接临时用 puppeteer launch
        // 如果是要监控你自己的实体浏览器，改成 puppeteer.connect({ browserURL: 'http://127.0.0.1:9222' })
        console.log("[1/3] 正在启动无头浏览器...");
        const browser = await puppeteer.launch({
            headless: "new",
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-certificate-errors'],
            ignoreHTTPSErrors: true
        });
        
        const page = await browser.newPage();
        
        // 核心：开启网络请求拦截和监听机制
        console.log("[2/3] 已开启 CDP 底层 Network Domain 监听...");
        
        // 监听发出的所有请求
        page.on('request', request => {
            const url = request.url();
            // 过滤掉图片、CSS等无用资源，只看核心的 API 请求和网页
            if (['image', 'stylesheet', 'font', 'media'].includes(request.resourceType())) {
                 request.continue(); // 放行不监控
                 return;
            }
            
            console.log(`\n[⬆️ 发包] -> ${request.method()} ${url}`);
            
            // 打印 POST 请求携带的参数内容 (极其重要：用来抓抢课的隐藏 Payload)
            if (request.method() === 'POST' && request.postData()) {
                console.log(`    📦 Payload: ${request.postData()}`);
            }
            
            // 打印它带了什么特殊的 Header (比如 NetFUNNEL 的 Key)
            const headers = request.headers();
            if (headers['x-netfunnel'] || headers['authorization']) {
                console.log(`    🔑 鉴权 Header:`, headers);
            }
            
            request.continue(); // 放行请求
        });

        // 监听收到的所有响应
        page.on('response', async response => {
            const request = response.request();
            if (['image', 'stylesheet', 'font', 'media'].includes(request.resourceType())) return;

            const status = response.status();
            const url = response.url();
            
            console.log(`[⬇️ 收包] <- ${status} ${url}`);
            
            // 如果遇到排队拦截或者特定接口返回 200，我们可以尝试读取它的 JSON 或内容
            // 比如监控返回的剩余人数
            if (url.includes('netfunnel') && status === 200) {
                 try {
                     const text = await response.text();
                     console.log(`    ⚡ 排队系统返回信息: ${text.substring(0, 50)}...`);
                 } catch (e) {
                     // 忽略读取失败
                 }
            }
        });
        
        await page.setRequestInterception(true); // 必须开启拦截才能生效上面的 continue

        console.log(`[3/3] 正在访问 TOPIK 主页，请观察监控台输出的发包日志...\n`);
        await page.goto('https://register.topik.go.kr/main.do', { waitUntil: 'networkidle2', timeout: 30000 });
        
        console.log("\n=========================================");
        console.log("✅ 页面加载完毕。在这个状态下：");
        console.log("页面里面任何通过 fetch/XHR/表单 发射的请求，全都会被上方的代码截获并打印出来！");
        console.log("=========================================");
        
        await browser.close();

    } catch (e) {
        console.error("❌ 监控错误:", e.message);
    }
}

monitorNetwork();
