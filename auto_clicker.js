const puppeteer = require('puppeteer-core');
const axios = require('axios');

// ========== 修改这里的目标时间（必须是 24小时制 本地机器时间） ==========
// 比如你要周四上午10点抢，这里的数字对应: 2026年3月12日 10:00:00
// 为了安全，建议你可以先设成现在时间后的 1 分钟测试一下它会不会点
const TARGET_TIME_MS = new Date('2026-03-12T10:00:00.000+09:00').getTime(); 
const ADVANCE_MS = 100; // 提前 100 毫秒开始点击以抵消网络和渲染延迟

async function getServerTimeOffset(url) {
    try {
        const startObj = Date.now();
        const res = await axios.head(url);
        const endObj = Date.now();
        const localNowObj = startObj + (endObj - startObj) / 2;
        const serverDate = new Date(res.headers.date).getTime();
        return localNowObj - serverDate;
    } catch(e) {
        console.log("对时失败，将默认使用本地系统时间");
        return 0;
    }
}

async function startAutoClick() {
    console.log("=========================================");
    console.log("🤖 自动化按钮狙击程序已启动... ");
    console.log("=========================================\n");

    try {
        // 1. 连接到你的真实浏览器
        const browser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222', defaultViewport: null });
        
        // 2. 找到你在看的那个网页
        const pages = await browser.pages();
        // 找标题或 URL 里包含 topik 的，找不到就默认拿当前活动的第一个标签
        let targetPage = pages.find(p => p.url().includes('topik.go.kr'));
        if (!targetPage) targetPage = pages[0]; 

        console.log(`✅ 已接管页面: ${await targetPage.title()}`);
        
        // 3. 校准时间
        console.log("\n⏳ 正在与韩国服务器对时...");
        const offset = await getServerTimeOffset('https://register.topik.go.kr/');
        console.log(`   -> 对时完毕。时差偏移量: ${offset} ms\n`);

        console.log(`🎯 目标开抢时间: ${new Date(TARGET_TIME_MS).toLocaleString()}`);
        console.log(`进入终极潜伏模式... 到达时间后将毫秒级自动点击包含 '접수 바로가기' 文本的按钮`);

        // 4. 死循环等待时间
        while (true) {
            const now = Date.now() - offset; // 换算成精确的服务器当前时间
            const timeToWait = TARGET_TIME_MS - now;

            if (timeToWait <= ADVANCE_MS) {
                console.log(`\n💥 [${new Date().toISOString()}] 时间到！开火！！！`);
                
                // 【核心绝招】在页面环境里执行原生 JS 寻找并点击按钮
                // 因为 Puppeteer 的 page.click() 有时会有延迟或找不到元素，原生 DOM 点击最快最猛！
                const result = await targetPage.evaluate(() => {
                    // 策略1：通过文本模糊匹配寻找所有的 a, button, span
                    const allElements = document.querySelectorAll('a, button, span, div');
                    let clicked = false;
                    for (let el of allElements) {
                        // 如果元素文本包含 "접수 바로가기" (去报名)
                        if (el.innerText && el.innerText.includes('접수 바로가기')) {
                            el.click(); // 触发原生点击事件！
                            clicked = true;
                            // 不要 return，为了保险，把页面上所有包含这个字眼的不管三七二十一全点一次
                        }
                    }
                    return clicked ? "✅ 成功找到并点击了目标按钮！" : "❌ 页面上未找到该文字的按钮";
                });
                
                console.log(result);
                
                // 如果它 10 点整需要你先刷一下网页才能看到按钮，就取消下面一行的注释：
                // await targetPage.reload({ waitUntil: 'domcontentloaded' });
                
                break; // 点击完成，退出循环
            }

            // 休眠策略：平时多睡一会儿，快到点了疯狂自旋
            if (timeToWait > 60000) {
                await sleep(5000); // 还差一分钟以上，每5秒醒一次
                console.log(`   还剩 >1 分钟... (当前服务器时间: ${new Date(now).toLocaleTimeString()})`);
            } else if (timeToWait > 1000) {
                await sleep(500);  // 还差一秒以上，每半秒醒一次
            } else {
                // 最后 1 秒内，不休眠，全速空转计算时间
            }
        }
        
    } catch (e) {
        console.error("发生严重错误:", e.message);
        console.log("提示：请确认你已经在终端通过命令开启了带有 9222 端口的 Chrome！");
    }
}

const sleep = ms => new Promise(res => setTimeout(res, ms));

startAutoClick();
