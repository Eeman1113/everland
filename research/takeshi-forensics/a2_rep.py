import json,collections,re,statistics as st
ev=json.load(open('events.json'))
C=collections.Counter
def toks(s): return re.findall(r"[a-z']+",s.lower().replace('’',"'"))
def ngrams(t,n): return [' '.join(t[i:i+n]) for i in range(len(t)-n+1)]
def norm(s): return ' '.join(toks(s))
def report(name,texts,n=5,top=15):
    T=[toks(x) for x in texts]
    print(f'\n=== {name}: n={len(texts)}, unique exact={len(set(norm(x) for x in texts))}')
    g=C(); docf=C()
    for t in T:
        ng=ngrams(t,n); g.update(ng); docf.update(set(ng))
    tot=sum(g.values()); rep=sum(v for v in g.values() if v>1)
    print(f' {n}-gram tokens {tot}, share in repeated {n}-grams {rep/tot:.1%}, distinct {len(g)}')
    for k,v in docf.most_common(top): print(f'   {v:5d} docs ({v/len(T):.0%}): {k}')
    op=C(' '.join(t[:3]) for t in T if t); print(' top 3-word openers',op.most_common(6))
    return T
R=[e['body'] for e in ev if e['k']=='reflect']; report('reflections',R)
S=[e['body'] for e in ev if e['k']=='story']; T=report('story so far',S,n=6)
# consecutive story identical
same=sum(1 for a,b in zip(S,S[1:]) if norm(a)==norm(b)); print(' consecutive identical stories',same,'of',len(S)-1)
def jac(a,b): a,b=set(a),set(b); return len(a&b)/len(a|b) if a|b else 1
js=[jac(ngrams(toks(a),3),ngrams(toks(b),3)) for a,b in zip(S,S[1:])]
print(' consecutive story 3-gram jaccard',round(st.mean(js),3),'median',round(sorted(js)[len(js)//2],3))
# story uniqueness by quarter of life
n=len(S)
for qi in range(4):
    seg=S[qi*n//4:(qi+1)*n//4]; print('  quarter',qi,'unique stories',len(set(norm(x) for x in seg)),'/',len(seg))
sp=[e for e in ev if e['k']=='speech' and e['spk']=='Takeshi Moriyama']
report('Takeshi speech',[e['body'] for e in sp],n=4)
yo=sum(1 for e in sp if re.search(r'\byo\b',e['body'].lower())); print(' speech lines ending/containing "yo":',yo,'/',len(sp))
dec=[e for e in ev if e['k']=='decide']
says=[e['says'] for e in dec if e.get('says')]
yo2=sum(1 for s in says if re.search(r'\byo\b',s.lower())); print(' decision says with yo',yo2,'/',len(says))
print(' top says',C(norm(s) for s in says).most_common(10))
allyo=sum(len(re.findall(r'\byo\b',e['text'].lower())) for e in ev); print(' total "yo" in log',allyo)
intents=[e['intent'] for e in dec if e.get('intent')]
print('\nintents n',len(intents),'unique',len(set(intents)))
print(C(intents).most_common(15))
reasons=[e['reason'] for e in dec if e.get('reason')]
report('improvised reasons',reasons,n=4,top=10)
hung=sum(1 for r in reasons if re.search(r'hungry|starv|famish|stomach|growl',r,re.I)); print(' reasons mentioning hunger',hung,'/',len(reasons))
# openers to conversations: first Takeshi line after tstart
opn=[];pairs=[]
for i,e in enumerate(ev):
    if e['k']=='tstart':
        for x in ev[i+1:i+4]:
            if x['k']=='speech':
                if x['spk']=='Takeshi Moriyama': opn.append((e['person'],x['body']))
                break
print('\nconversation openers by Takeshi',len(opn),'unique',len(set(norm(b) for p,b in opn)))
def key(b): return ' '.join(toks(b)[:4])
print(' top opener first-4-words',C(key(b) for p,b in opn).most_common(12))
# rain/broth openers
print(' openers mentioning rain',sum('rain' in b.lower() for p,b in opn),' broth',sum('broth' in b.lower() for p,b in opn),' coffee',sum('coffee' in b.lower() for p,b in opn))
# same line to same person
pl=C((e['to'],norm(e['body'])) for e in sp if e['to'])
dup=[(k,v) for k,v in pl.items() if v>1]; print(' exact (person,line) duplicates',len(dup),'covering',sum(v for k,v in dup),'of',sum(pl.values()))
for k,v in sorted(dup,key=lambda x:-x[1])[:8]: print('   ',v,k)
# NPC replies repetition
npc=[e for e in ev if e['k']=='speech' and e['spk']!='Takeshi Moriyama']
report('NPC replies',[e['body'] for e in npc],n=4,top=10)
# thinking repetition
th=[e['think'] for e in ev if e['k']=='speech' and e.get('think')]
report('thinking',th,n=4,top=10)
# plan block jaccard
plans=[e for e in ev if e['k']=='plan']
def bset(p): return set(re.sub(r'^\d\d:\d\d ','',b) for b in p['blocks'])
def bseq(p): return set(p['blocks'])
j1=[jac(bset(a),bset(b)) for a,b in zip(plans,plans[1:])]
j7=[jac(bset(a),bset(b)) for a,b in zip(plans,plans[7:])]
jt=[jac(bseq(a),bseq(b)) for a,b in zip(plans,plans[7:])]
print('\nplan block-set jaccard consecutive',round(st.mean(j1),3),' same weekday (lag7)',round(st.mean(j7),3),' lag7 incl times',round(st.mean(jt),3))
print(' identical plans (lag1 with times)',sum(bseq(a)==bseq(b) for a,b in zip(plans,plans[1:])),' lag7',sum(bseq(a)==bseq(b) for a,b in zip(plans,plans[7:])))
print(' distinct full plans',len(set(tuple(p['blocks']) for p in plans)),'/',len(plans))
print(' top plans',[ (v,k[:6]) for k,v in C(tuple(p['blocks']) for p in plans).most_common(3)])
print(' top blocks',C(b for p in plans for b in p['blocks']).most_common(15))
print(' focus top',C(p['focus'] for p in plans).most_common(12))
print(' focus unique',len(set(p['focus'] for p in plans)))
report('plan quotes',[p['quote'] or '' for p in plans],n=4,top=10)
# home loops
runs=[];cur=0
for e in dec:
    if e['act']=='home': cur+=1
    else:
        if cur: runs.append(cur)
        cur=0
print('\ngo-home runs',C(runs).most_common(), 'decisions that are home->home',sum(r-1 for r in runs))
# share of decisions that are follow-plan vs improvise
print('planned decisions',sum(e['planned'] for e in dec),'improv',sum(e['improv'] for e in dec),'total',len(dec))
print('stays put',sum(e['act']=='stay' for e in dec))
print('stay reasons top',C(' '.join(toks(e['reason'] or '')[:5]) for e in dec if e['act']=='stay').most_common(8))
