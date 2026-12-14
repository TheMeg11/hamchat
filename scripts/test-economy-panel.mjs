// Read-only UI smoke test. Requires a deliberately seeded LOCAL test service.
import assert from 'node:assert/strict';
import {chromium as playwright} from 'playwright-core';
import chromium from '@sparticuz/chromium';
const base=process.env.E2E_BASE_URL||'http://127.0.0.1:8000';
assert(['127.0.0.1','localhost'].includes(new URL(base).hostname),'Local test service only');
const browser=await playwright.launch({headless:true,executablePath:await chromium.executablePath(),
  args:chromium.args.filter(x=>!x.includes('disable-web-security')&&!x.includes('allow-running-insecure-content'))});
const page=await browser.newPage({viewport:{width:1440,height:1000}});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
try {
  await page.goto(base+'/auth/login');
  await page.locator('input[name=username]').fill('preview');
  await page.locator('input[name=password]').fill('Preview-Local-Only-Password123');
  await page.getByRole('button',{name:'ورود به پنل هم‌چت',exact:true}).click();
  await page.waitForURL(base+'/');
  await page.goto(base+'/economy-health');
  await page.getByRole('heading',{name:'📊 سلامت اقتصادی ربات',exact:true}).waitFor();
  await page.getByRole('heading',{name:'دفتر تراکنش‌ها',exact:true}).waitFor();
  assert.equal(await page.locator('table').count(),8);
  const download=page.waitForEvent('download');
  await page.getByRole('link',{name:'⬇ دریافت CSV همه تراکنش‌های این فیلتر',exact:true}).click();
  assert.equal((await download).suggestedFilename(),'economy-ledger.csv');
  await page.goto(base+'/chats');
  const next=page.getByRole('button',{name:'صفحه بعدی',exact:true});
  await next.waitFor();
  await page.waitForFunction(()=>{const buttons=[...document.querySelectorAll('button')];return buttons.some(b=>b.textContent==='صفحه بعدی'&&!b.disabled);});
  assert(await next.isEnabled(),'Seed at least 51 nonempty chats');
  const response=page.waitForResponse(r=>r.url().includes('/api/admin/v1/chats?')&&new URL(r.url()).searchParams.get('page')==='2');
  await next.click();assert.equal((await response).status(),200);
  await page.getByPlaceholder('جستجو در همه چت‌ها: شناسه، نام، کد عمومی یا متن…').fill('no-synthetic-match-abcxyz');
  await page.getByText('مکالمه‌ای با این فیلترها یافت نشد',{exact:true}).waitFor();
  await page.goto(base+'/backups');
  await page.getByRole('heading',{name:'پشتیبان‌گیری و بازیابی پایگاه‌داده',exact:true}).waitFor();
  await page.getByText('سیاست بکاپ:',{exact:false}).first().waitFor();
  await page.setViewportSize({width:390,height:844});await page.goto(base+'/economy-health');
  await page.getByRole('heading',{name:'دفتر تراکنش‌ها',exact:true}).waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Mobile horizontal overflow');
  assert.deepEqual(errors,[]);console.log('Economy, CSV, chat pagination/search, backup policy and mobile checks passed');
} finally {await browser.close();}
