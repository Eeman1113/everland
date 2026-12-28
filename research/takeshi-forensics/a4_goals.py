import json,collections,re,statistics as st
ev=json.load(open('events.json'));C=collections.Counter
g0=ev[0]['abs']
B=lambda e:(e['abs']-g0)//1440//100  # 100-game-day buckets
nb=max(B(e) for e in ev)+1
TXT=[e for e in ev if e['k'] in('reflect','story','plan','speech','decide','thought','away')]
def txt(e):
    if e['k']=='plan': return ' '.join(e['blocks'])+' '+e['focus']+' '+(e['quote'] or '')
    if e['k']=='speech': return e['body']+' '+(e.get('think') or '')
    return e.get('body') or e['text']
G={'scooter':r'scooter','murakami/reading':r'murakami|novel|\bpages?\b|\bread','savings/money':r'sav(e|ing)|fund|budget|¥','napkin ritual':r'napkin','double-tap':r'tap(ping)? twice|double.tap','jazz/vinyl':r'jazz|vinyl|miles|coltrane|sax','cigarette':r'cigarette|smoke','beach/sea':r'beach|\bsea\b','river':r'river','shrine':r'shrine','takoyaki':r'takoyaki','flowers/Hana':r'bouquet|florist|lily|flower','burnout/Nagoya past':r'nagoya|corporate|burn(ed|ing)? out|boardroom','family':r'daughter|\bson\b|wife|ex-wife|family|grandchild|brother|sister|mother|father','health/body':r'back (pain|ache)|knee|sore|ache|cough|cold\b|fever|sick|ill\b|doctor|hospital|medicine|tired|fatigue|exhaust','new job/career':r'promotion|raise|new job|quit|career|retire','cooking/learning skill':r'learn|lesson|class|practice|skill|recipe','relationship/romance':r'date\b|romance|love|crush|lonely|loneliness','friendship depth':r'friend'}
print('bucket(100 game days) n_texts',[sum(1 for e in TXT if B(e)==b) for b in range(nb)])
for k,r in G.items():
    rr=re.compile(r,re.I); cnt=[0]*nb; tot=[0]*nb
    for e in TXT:
        b=B(e); tot[b]+=1
        if rr.search(txt(e)): cnt[b]+=1
    print('%-22s'%k,' '.join('%4.0f'%(1000*c/t) for c,t in zip(cnt,tot)),'  (per mille)  total',sum(cnt))
# Scooter: any progress amounts / purchase
sc=[e for e in TXT if re.search(r'scooter',txt(e),re.I)]
amts=[(e['real'],m) for e in sc for m in re.findall(r'¥\s?([\d,]+)',txt(e))]
print('scooter mentions',len(sc),'with ¥ amounts',len(amts),amts[:10],amts[-10:])
print('scooter price mentions',[txt(e)[:160] for e in sc if re.search(r'price|cost|costs|need ¥|goal',txt(e),re.I)][:6])
print('purchase words',[txt(e)[:160] for e in sc if re.search(r'bought|buy it|finally (got|have)|my scooter|rode',txt(e),re.I)][:6])
# Murakami progress: page numbers / chapter
mk=[txt(e) for e in TXT if re.search(r'murakami',txt(e),re.I)]
print('murakami mentions',len(mk),'page numbers',C(re.findall(r'(?:page|pages|chapter)\s*(\d+)',' '.join(mk),re.I)).most_common(10))
print('murakami title mentions',C(re.findall(r'norwegian wood|kafka|wind-up|1q84|hard-boiled|sputnik|killing commendatore',' '.join(mk).lower())).most_common())
# focus evolution: first appearance of each focus "theme"
plans=[e for e in ev if e['k']=='plan']
print('focus by bucket (top3):')
for b in range(nb):
    print(' ',b,C(p['focus'] for p in plans if B(p)==b).most_common(3))
# moods
print('mood overall',C(p['mood'] for p in plans).most_common(25))
print('distinct moods',len(set(p['mood'] for p in plans)))
for b in range(nb):
    print(' mood bucket',b,C(p['mood'] for p in plans if B(p)==b).most_common(5))
NEG=re.compile(r'tired|exhaust|frustrat|annoy|worr|anxious|sad|lonely|angry|upset|irritat|grumpy|drained|weary|low\b|melanch|restless',re.I)
negm=[p['mood'] for p in plans if NEG.search(p['mood'])]; print('negative-ish moods',len(negm),C(negm).most_common(10))
# reflection sentiment lexicon
POS=set('good warm cozy grateful calm quiet steady comfort soft peace smile laugh glad nice gentle content satisf happy small victory anchor perfect bright'.split())
NEGW=set('tired fatigue heavy ache lonely sad worried worry anxious frustrated annoyed angry regret empty cold hurt sore lost miss missed pain drained hollow bitter stress stressed'.split())
refl=[e for e in ev if e['k']=='reflect']
def sent(s):
    t=re.findall(r"[a-z]+",s.lower()); p=sum(w in POS for w in t); n=sum(w in NEGW for w in t); return p,n
for b in range(nb):
    R=[sent(e['body']) for e in refl if B(e)==b]
    if R: print(' refl bucket',b,'n',len(R),'pos/refl %.2f neg/refl %.2f  share with any neg %.0f%%'%(st.mean(p for p,n in R),st.mean(n for p,n in R),100*sum(n>0 for p,n in R)/len(R)))
print('neg words in reflections',C(w for e in refl for w in re.findall(r'[a-z]+',e['body'].lower()) if w in NEGW).most_common(12))
# setbacks
SB=re.compile(r'late|missed|lost|broke|stole|robbed|fired|argu|fight|accident|injur|fell|spilled|burn(ed|t) my|short.changed|scold|complain|rude|sick|flu|fever|closed',re.I)
sbs=[(e['real'],e['k'],txt(e)[:150]) for e in TXT if e['k'] in('reflect','story') and SB.search(txt(e))]
print('setback-ish in reflect/story',len(sbs)); 
for x in sbs[:12]: print('  ',x)
