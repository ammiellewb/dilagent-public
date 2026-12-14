from playwright.sync_api import sync_playwright
from pathlib import Path
from PIL import Image
import os,sys
label=sys.argv[1]
sizes=[('desktop',1440,900),('mobile',390,844)]
if label=='final': sizes += [('laptop',1366,768),('tablet',834,1112)]
imgs=[]
with sync_playwright() as pw:
 exe=os.getenv('CHROME_BINARY') or pw.chromium.executable_path
 if not Path(exe).exists(): exe=next((Path(os.environ['LOCALAPPDATA'])/'ms-playwright').glob('chromium-*/chrome-win64/chrome.exe'))
 browser=pw.chromium.launch(executable_path=str(exe))
 for device,w,h in sizes:
  page=browser.new_page(viewport=dict(width=w,height=h),reduced_motion='reduce')
  page.on('pageerror',lambda e:print('JS ERROR',str(e)))
  page.goto(os.getenv('APP_URL','http://127.0.0.1:8128'))
  page.wait_for_timeout(700)
  if label in ('before','final'): page.locator('#directoryRows [data-patient="shah-demo"]').click()
  dest=Path('docs/ui-review')/f'{label}-{device}.png'
  page.screenshot(path=dest)
  print(device,page.locator('h1').all_text_contents(),page.evaluate('document.documentElement.scrollWidth'))
  im=Image.open(dest); im.thumbnail((600,390)); imgs.append(im.copy())
  if label=='final':
   for sel,key in [('#explain','explanation'),('#openPhysicianVoice','voice')]:
    if key!='voice' or not page.locator('#physicianVoice').is_visible(): page.locator(sel).click()
    page.wait_for_timeout(400);page.screenshot(path=dest.with_name(f'{key}-{device}.png'))
   page.locator('#closeVoice').click();page.locator('[data-tab="chart"]').click();page.evaluate('scrollTo(0,0)');page.screenshot(path=dest.with_name(f'chart-{device}.png'))
  page.close()
 browser.close()
out=Image.new('RGB',(sum(i.width for i in imgs),max(i.height for i in imgs)),'white')
x=0
for i in imgs:out.paste(i,(x,0));x+=i.width
out.save(Path(os.environ['TEMP'])/'mi-preview.jpg')
