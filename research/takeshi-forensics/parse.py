import re, json, sys, datetime as dt
import sys
F = sys.argv[1] if len(sys.argv) > 1 else 'log.txt'  # the exported life log (/lifelog: Export full log)
WD={'Mon':0,'Tue':1,'Wed':2,'Thu':3,'Fri':4,'Sat':5,'Sun':6}
ME='Takeshi Moriyama'
rx=re.compile(r'^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) \| (\w{3}) (\d\d):(\d\d) \| (.*)$')
ev=[];GL=[]
prev_abs=None; prev_real=None
for ln in open(F,encoding='utf-8'):
    ln=ln.rstrip('\n')
    m=rx.match(ln)
    if not m:
        if ev: ev[-1]['text']+='\n'+ln
        continue
    real=dt.datetime.strptime(m[1],'%Y-%m-%d %H:%M:%S')
    wk=WD[m[2]]; hh=int(m[3]); mm=int(m[4])
    wmin=wk*1440+hh*60+mm
    if prev_abs is None:
        absm=wmin
    else:
        est=prev_abs+(real-prev_real).total_seconds()*2
        # pick value congruent to wmin mod 10080 closest to est, but >= prev_abs-5
        k=round((est-wmin)/10080)
        cands=[wmin+10080*(k+d) for d in (-1,0,1)]
        absm=min(cands,key=lambda c:abs(c-est))
        if absm<prev_abs-30:
            GL.append((m[1],m[2],hh,mm,prev_abs-absm))
            if hh==0 and mm<5: absm+=1440  # weekday label lags at midnight
    prev_abs=absm; prev_real=real
    ev.append(dict(real=m[1],wd=m[2],hh=hh,mm=mm,abs=absm,text=m[5]))
# classify
def cls(e):
    t=e['text']
    g=lambda p: re.search(p,t)
    if t.startswith('[server]'): e['k']='server'; return
    if t.startswith('[groq]'): e['k']='groq'; return
    if t.startswith('[genesis]') or t.startswith('[body]'): e['k']='sys'; return
    if t.startswith('story so far:'): e['k']='story'; e['body']=t[len('story so far:'):].strip(); return
    m=g(r'^· .+? arrives at (.+?)(?: \((\d+) min on the way\))?$')
    if m: e.update(k='arrive',place=m[1],mins=int(m[2]) if m[2] else None); return
    m=g(r'^· .+? takes the (.+?) from (.+?) to (.+?) \(¥(\d+)\)')
    if m: e.update(k='tram',line=m[1],frm=m[2],to=m[3],amt=int(m[4])); return
    m=g(r'^· .+? pays ¥([\d,]+) at (.+)$')
    if m: e.update(k='pay',amt=int(m[1].replace(',','')),place=m[2]); return
    m=g(r'^· .+? ends the shift \(earned ¥([\d,]+)\)')
    if m: e.update(k='earn',amt=int(m[1].replace(',',''))); return
    m=g(r'^· .+? starts talking with (.+)$')
    if m: e.update(k='tstart',person=m[1]); return
    m=g(r'^· .+? and (.+?) part(?: \((.+)\))?$')
    if m: e.update(k='tpart',person=m[1],reason=m[2]); return
    m=g(r'^· .+? looks around "(.+?)"(?: \((.+)\))?')
    if m: e.update(k='project_arr',project=m[1],quarter=m[2]); return
    if t.startswith('· '): e['k']='otherdot'; return
    m=g(r'^.+? reflects: “(.*)”?$')
    if m: e.update(k='reflect',body=m[1].rstrip('”')); return
    m=g(r'^.+? thinks: “(.*)”')
    if m: e.update(k='thought',body=m[1]); return
    if ' — while away (' in t:
        m=g(r'while away \((\d+) h\): (.*?) \[wallet ¥([\d,]+)\]')
        e.update(k='away',hours=int(m[1]),body=m[2],wallet=int(m[3].replace(',',''))); return
    m=g(r'plans the day \((.+?)\): (.*?) — focus: (.*?)(?: · “(.*)”)?$')
    if m:
        blocks=[b.strip() for b in m[2].split(',')]
        e.update(k='plan',mood=m[1],blocks=blocks,focus=m[3],quote=m[4]); return
    m=g(r'^(Takeshi Moriyama) → ([^:“]+?): “(.*?)”(?: \(thinking: (.*)\))?$')
    if m: e.update(k='speech',spk=ME,to=m[2],body=m[3],think=m[4]); return
    m=g(r'^([^:“]+?): “(.*?)”(?: \(thinking: (.*)\))?$')
    if m: e.update(k='speech',spk=m[1],to=None,body=m[2],think=m[3]); return
    if t.startswith(ME+' '):
        h=g(r' for ([\d.]+) h\b'); e['hours']=float(h[1]) if h else None
        e['improv']= ' — “' in t
        e['planned']= t.endswith('[plan]')
        s=g(r' · says “(.*?)”'); e['says']=s[1] if s else None
        r=g(r' — “(.*?)”'); e['reason']=r[1] if r else None
        i=g(r' for [\d.]+ h \((.*?)\)'); e['intent']=i[1] if i else None
        acts=[('work',r'heads to work'),('sleep',r'goes to bed|falls asleep'),('home',r'goes home'),('eat',r'goes to eat at|grabs street food'),('cafe',r'gets a coffee'),('bench',r'sits on a bench'),('river',r'sits by the river'),('shrine',r'climbs to the shrine'),('walk',r'walks in'),('shop',r'browses'),('stay',r'stays put'),('project',r'looks around')]
        e['act']='other'
        for a,p in acts:
            if re.search(p,t): e['act']=a; break
        p=g(r' (?:at|in|browses|around) "?([A-Z][^(·"]+?)"? for [\d.]+ h')
        e['place']=p[1].strip() if p else {'home':'home','sleep':'home','stay':None,'bench':'bench','river':'river','shrine':'shrine'}.get(e['act'])
        if e['act']=='eat' and 'yatai' in t: e['place']='yatai'
        e['k']='decide'; return
    e['k']='other'
for e in ev: cls(e)
json.dump(ev,open('events.json','w'),ensure_ascii=False)
from collections import Counter
print(len(ev),Counter(e['k'] for e in ev))
print(Counter(e.get('act') for e in ev if e['k']=='decide'))
print('backsteps',len(GL),GL[:5]);print('game span days',(ev[-1]['abs']-ev[0]['abs'])/1440)
for e in ev:
    if e['k']=='other': print(e['text'][:200])
