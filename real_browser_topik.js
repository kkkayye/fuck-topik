const { connect } = require('puppeteer-real-browser');

async function main() {
    console.log("=========================================");
    console.log("🚀 puppeteer-real-browser + Turnstile 自动过验证");
    console.log("=========================================\n");

    console.log("[1/5] 启动真实浏览器 (带 Turnstile 自动处理)...");

    const { browser, page } = await connect({
        headless: false,         // 必须用有头模式
        turnstile: true,         // 自动处理 Cloudflare Turnstile！
        connectOption: {},
        disableXvfb: false,      // macOS 不需要 Xvfb
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--ignore-certificate-errors',
            '--window-size=1280,900'
        ]
    });

    console.log("✅ 真实浏览器已启动！\n");

    // 监听所有网络请求
    page.on('request', req => {
        const url = req.url();
        if (['image', 'stylesheet', 'font', 'media'].includes(req.resourceType())) return;
        if (url.includes('topik.go.kr') || url.includes('webgate') || url.includes('wg')) {
            console.log(`[⬆️ 发包] ${req.method()} ${url}`);
            if (req.method() === 'POST' && req.postData()) {
                console.log(`    📦 Payload: ${req.postData().substring(0, 200)}`);
            }
        }
    });
    page.on('response', async res => {
        const url = res.url();
        if (['image', 'stylesheet', 'font', 'media'].includes(res.request().resourceType())) return;
        if (url.includes('topik.go.kr') || url.includes('webgate') || url.includes('wg')) {
            console.log(`[⬇️ 收包] ${res.status()} ${url}`);
        }
    });

    // 监听页面跳转
    page.on('framenavigated', frame => {
        if (frame === page.mainFrame()) {
            console.log(`\n🔀 [页面跳转!] -> ${frame.url()}`);
        }
    });

    console.log("[2/5] 打开 TOPIK CDN 注册页面...");
    await page.goto('https://cdn.topik.go.kr/register.html', { waitUntil: 'networkidle2', timeout: 30000 });
    console.log(`   -> 当前页面: ${page.url()}`);
    console.log(`   -> 页面标题: "${await page.title()}"\n`);

    // 等待 Turnstile 自动处理
    console.log("[3/5] 等待 Cloudflare Turnstile 自动验证...");
    console.log("   (puppeteer-real-browser 的 turnstile:true 会自动勾选验证框)");

    // 循环检测 Turnstile Token 是否已生成
    let tokenReady = false;
    for (let i = 0; i < 30; i++) { // 最多等 30 秒
        tokenReady = await page.evaluate(() => {
            return !!(window.$WG && window.$WG.mdsTurnstileToken);
        });

        if (tokenReady) {
            const token = await page.evaluate(() => window.$WG.mdsTurnstileToken);
            console.log(`\n   ✅ Turnstile Token 已获取！(${token.substring(0, 30)}...)`);
            break;
        }

        if (i % 5 === 0) {
            console.log(`   等待中... (${i}秒)`);
        }
        await new Promise(r => setTimeout(r, 1000));
    }

    if (!tokenReady) {
        console.log("\n   ⚠️ 30秒内未自动获取 Turnstile Token，尝试手动触发...");
        // 尝试寻找 Turnstile iframe 并点击
        try {
            const frames = page.frames();
            for (const frame of frames) {
                if (frame.url().includes('challenges.cloudflare.com')) {
                    console.log(`   找到 Turnstile iframe: ${frame.url().substring(0, 80)}`);
                    const checkbox = await frame.$('input[type="checkbox"]');
                    if (checkbox) {
                        await checkbox.click();
                        console.log("   已点击 Turnstile 复选框");
                    } else {
                        // 点击 iframe 内的任意验证元素
                        await frame.click('body');
                        console.log("   已点击 Turnstile iframe body");
                    }
                }
            }
            // 再等 5 秒
            await new Promise(r => setTimeout(r, 5000));
            tokenReady = await page.evaluate(() => !!(window.$WG && window.$WG.mdsTurnstileToken));
        } catch (e) {
            console.log("   手动触发失败:", e.message);
        }
    }

    console.log(`\n[4/5] 点击 '접수 바로가기' 按钮 (调用 startWebGate(823))...\n`);

    // 截图保存当前状态
    await page.screenshot({ path: '/Users/kk/.gemini/antigravity/scratch/topik-bot-test/real_before_click.png', fullPage: true });

    // 直接在页面注入调用 startWebGate(823)
    const result = await page.evaluate(() => {
        try {
            if (typeof startWebGate === 'function') {
                startWebGate(823);
                return { success: true, msg: "startWebGate(823) 已调用！" };
            } else {
                // 备选：直接点按钮
                const btn = document.querySelector('button.blue');
                if (btn) {
                    btn.click();
                    return { success: true, msg: "按钮已点击！" };
                }
                return { success: false, msg: "找不到函数和按钮" };
            }
        } catch (e) {
            return { success: false, msg: e.message };
        }
    });

    console.log(`   -> ${result.msg}`);

    // 等待排队系统响应或页面跳转
    console.log("\n[5/5] 等待 WebGate 排队系统响应...\n");

    // 最多等 30 秒观察变化
    for (let i = 0; i < 30; i++) {
        const currentUrl = page.url();

        // 如果页面跳转到了 register.topik.go.kr/login.do，说明排队成功了！
        if (currentUrl.includes('login.do') || currentUrl.includes('register.topik.go.kr')) {
            console.log(`\n🎉🎉🎉 排队成功！已跳转到: ${currentUrl}`);
            break;
        }

        // 检查是否有弹窗（SweetAlert2）
        const alertInfo = await page.evaluate(() => {
            const swal = document.querySelector('.swal2-popup');
            if (swal && swal.offsetParent !== null) {
                return {
                    visible: true,
                    html: swal.querySelector('.swal2-html-container')?.innerText || '',
                    title: swal.querySelector('.swal2-title')?.innerText || ''
                };
            }
            return { visible: false };
        });

        if (alertInfo.visible) {
            console.log(`   🔔 弹窗内容: "${alertInfo.html}"`);
            // 如果是 "매크로 식별" 错误，就自动点确认然后重试
            if (alertInfo.html.includes('매크로') || alertInfo.html.includes('식별')) {
                console.log("   → Turnstile 未通过，自动点击确认后等待重试...");
                await page.evaluate(() => {
                    const btn = document.querySelector('.swal2-confirm');
                    if (btn) btn.click();
                });
                await new Promise(r => setTimeout(r, 3000));
                // 重新尝试点击
                await page.evaluate(() => { if (typeof startWebGate === 'function') startWebGate(823); });
            } else {
                // 其他弹窗（比如"未到开放时间"等）
                console.log("   → 检测到非 Turnstile 弹窗（可能是排队/时间相关信息）");
                break;
            }
        }

        // 检查 WebGate 排队 UI
        const wgStatus = await page.evaluate(() => {
            const wgWrapper = document.getElementById('wg-ui-wrapper');
            if (wgWrapper && wgWrapper.style.display !== 'none') {
                return {
                    visible: true,
                    text: wgWrapper.innerText
                };
            }
            return { visible: false };
        });

        if (wgStatus.visible) {
            console.log(`   ⏳ WebGate 排队中: ${wgStatus.text}`);
        }

        if (i % 5 === 0 && i > 0) {
            console.log(`   等待响应中... (${i}秒)`);
        }

        await new Promise(r => setTimeout(r, 1000));
    }

    // 最终状态截图
    await page.screenshot({ path: '/Users/kk/.gemini/antigravity/scratch/topik-bot-test/real_after_click.png', fullPage: true });

    console.log(`\n📍 最终页面 URL: ${page.url()}`);
    console.log(`📍 最终页面标题: "${await page.title()}"`);
    console.log("   -> 已保存最终截图: real_after_click.png");

    console.log("\n=========================================");
    console.log("测试完毕。浏览器保持打开状态，你可以手动查看。");
    console.log("按 Ctrl+C 退出...");

    // 不关闭浏览器，让用户可以看到结果
    // await browser.close();
}

main().catch(err => {
    console.error("❌ 致命错误:", err);
});
