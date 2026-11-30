"use strict";
const el = (id) => document.getElementById(id);
const labels = {keep:"נשאר",archive:"לארכיון",recycle:"לסל המיחזור","":"טרם סומן"};
const data = {items:[], sections:{}, picks:{}, finished:false};
let section = "numbered", focus = "", currentPic = 0, queue = Promise.resolve(), timer, revision = 0;
let currentVariant = "";
let folder = "";
let choosing = false;
let editRevision = 0;
const values = new Map();
const modelInfo = new Map();
const modelParents = new Map();
const sourceInfo = id => modelInfo.get(id) || data.previousItems?.[id];
function previousChoiceTargets(id,pick){
  for(const source of [pick.sourceVariant,pick.variant,pick.previousFor,id]){
    if(!source)continue;
    if(modelParents.has(source))return [modelParents.get(source)];
    const targets=[data.aliases?.[source],...(data.relatedAliases?.[source]||[])].filter(Boolean);
    if(targets.length)return [...new Set(targets)];
  }
  return [];
}
const status = (text) => { el("status").textContent = text; };
function element(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
}
function button(label, action, className = "") {
  const b = element("button", className, label);
  b.type = "button"; b.addEventListener("click", action);
  return b;
}
function mark(v) { return data.picks[v.id] || {decision:"",note:""}; }
function earlierPicks(v) {
  const ids=new Set([...Object.keys(data.aliases||{}),...Object.keys(data.relatedAliases||{}),...Object.keys(data.picks)]);
  return [...ids]
    .filter(old=>{
      const pick=data.picks[old];
      return old!==v.id && pick && (pick.decision || pick.note) && previousChoiceTargets(old,pick).includes(v.id);
    })
    .map(old=>{const pick=data.picks[old];return {id:old,...pick,code:sourceInfo(pick.sourceVariant||pick.variant||pick.previousFor||old)?.code||sourceInfo(old)?.code||""};});
}
let publishedCatalog;
function draft() { return window.ReviewDraftStore.load(); }
async function preserveRetiredVariantChoices() {
  const candidates=data.items.filter(item=>{
    const pick=data.picks[item.id];
    return pick?.variant && !(item.variants?.map(v=>v.id)||[item.id]).includes(pick.variant);
  });
  if(!candidates.length)return;
  const state=await window.ReviewDraftStore.update(state=>{
    for(const item of candidates){
      const pick=state.picks[item.id];
      if(!pick?.variant || (item.variants?.map(v=>v.id)||[item.id]).includes(pick.variant))continue;
      const base=item.id+"::"+pick.variant+"::previous";
      let id=base,n=1;
      while(state.picks[id])id=base+"-"+n++;
      state.picks[id]={...pick,previousFor:item.id,sourceVariant:pick.variant};
      delete state.picks[item.id];state.finished=false;
    }
    return state;
  },'preserve-retired-variants');
  data.picks=state.picks;data.finished=state.finished;
}
function downloadDraft() {
  pending();
  queue.then(async()=>{
    const state=await draft();
    const indexed=new Map(data.items.map(v=>[v.id,v]));
    const items=Object.entries(state.picks).filter(([,v])=>v.decision||v.note)
      .map(([id,pick])=>{const previous=!!pick.previousFor||!indexed.has(id);const source=pick.sourceVariant||pick.variant||pick.previousFor||id;const v=sourceInfo(source)||sourceInfo(id);return {id,family:v?.section||"",folder:v?.group||"",code:v?.code||"",title:v?.title||"",previous,...pick};});
    const blob=new Blob([JSON.stringify({catalog:"Keterimon",formatVersion:2,exportedAt:new Date().toISOString(),finished:state.finished,items},null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    const link=element("a");link.href=url;link.download="Keterimon-review.json";link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }).catch(error=>status(error.message));
}
async function request(path, method="GET", body) {
  if(path==="/api/catalog") {
    if(!publishedCatalog)publishedCatalog=fetch("./catalog.json?v=review-20261130-durable").then(res=>{
      if(!res.ok)throw new Error("הגלריה לא נטענה");
      return res.json();
    });
    return publishedCatalog;
  }
  if(path.startsWith("/api/stats/")) return (await publishedCatalog).measurements[path.split("/").pop()];
  if(path==="/api/draft") return draft();
  let state;
  if(path==="/api/pick" && method==="POST"){
    state=await window.ReviewDraftStore.savePick(body.id,{decision:body.decision,note:body.note,...(body.variant ? {variant:body.variant} : {})});
  }else if(path==="/api/finish" && method==="POST"){
    state=await window.ReviewDraftStore.setFinished(true);
  }else{
    throw new Error("הפעולה אינה זמינה");
  }
  return {saved:true,state};
}
window.addEventListener("DOMContentLoaded",()=>{
  const exportButton=button("הורדת הבחירות",downloadDraft);
  exportButton.id="exportChoices";
  exportButton.style.marginInlineStart="8px";
  el("finish").after(exportButton);
  const input=element('input');input.type='file';input.accept='.json,application/json';input.hidden=true;input.id='importChoicesFile';
  const importButton=button('שחזור מקובץ בחירות',()=>input.click());importButton.id='importChoices';
  exportButton.after(importButton,input);
  input.addEventListener('change',async()=>{
    const file=input.files?.[0];if(!file)return;
    pending();
    try{
      await queue;
      if(file.size>10000000)throw new Error('קובץ הבחירות גדול מדי.');
      const result=await window.ReviewDraftStore.importChoices(JSON.parse(await file.text()));
      data.picks=result.state.picks;data.finished=result.state.finished;
      await preserveRetiredVariantChoices();renderCard();populate();
      status(`שוחזרו ${result.added} סימונים. ${result.conflicts ? result.conflicts+' סימונים קיימים נשמרו ללא דריסה.' : 'הסימונים הקיימים נשמרו.'}`);
    }catch(error){status('השחזור לא הושלם: '+error.message);}
    finally{input.value='';}
  });
});

function refreshSavedSummary(){
  const summary=el('savedSummary'),list=el('savedChoices');if(!summary||!list)return;
  const picks=Object.entries(data.picks).filter(([,pick])=>pick.decision||pick.note);
  const current=new Set(data.items.map(item=>item.id));
  const old=picks.filter(([id])=>!current.has(id)).length;
  const saved=window.ReviewDraftStore.status();
  const mode=saved.mode==='dual'?'כל סימון נשמר גם בעותק גיבוי במכשיר הזה.':saved.warning||'הבחירות נשמרות במכשיר הזה.';
  summary.textContent=`${picks.length} סימונים שמורים בסך הכול${old ? ' · '+old+' מהם על גרסאות קודמות או דגמים שאינם בתצוגה' : ''}. ${mode}`;
  list.replaceChildren();
  for(const [id,pick]of picks){
    const info=sourceInfo(pick.sourceVariant||pick.variant||pick.previousFor||id)||sourceInfo(id)||pick;
    const row=element('div','saved-choice');
    row.append(element('strong','',info?.title||info?.code||id),element('span','',labels[pick.decision]||'הערה בלבד'));
    if(!current.has(id))row.append(element('small','',pick.conflictWith?'נמצא סימון שונה נוסף · שני הסימונים נשמרו':'סימון מקורי שנשמר · אינו מאשר גרסה אחרת'));
    if(pick.note)row.append(element('p','',pick.note));
    list.append(row);
  }
  if(!picks.length)list.append(element('p','','לא נמצאו סימונים שמורים בדפדפן הזה. ניתן לשחזר קובץ בחירות מדפדפן אחר.'));
}

function pending() {
  if (!timer) return;
  clearTimeout(timer.timeout); save(timer.item); timer=null;
}
function save(v) {
  const version=++revision;
  const editedAt=editRevision;
  const pick={...mark(v),id:v.id};
  status("שומר את הסימון…");
  queue=queue.catch(()=>{}).then(()=>request("/api/pick","POST",pick));
  queue.then(result => {if(version===revision && editedAt===editRevision && !timer){data.picks=result.state.picks;data.finished=result.state.finished;populate();status(window.ReviewDraftStore.status().mode==='dual'?"הסימון נשמר עם עותק גיבוי.":"הסימון נשמר. "+window.ReviewDraftStore.status().warning);}},
             err => {if(version===revision) status(err.message+" · אפשר לסמן שוב כדי לנסות שנית.");});
  return queue;
}
async function choose(v,d) {
  if(choosing)return;
  choosing=true;
  editRevision++;
  pending();
  const all=listed();
  const index=all.findIndex(item=>item.id===v.id);
  const before=data.picks[v.id];
  data.picks[v.id]={...mark(v),decision:d,...(d && v.variants?.length ? {variant:currentVariant||v.variants[0].id} : {})}; data.finished=false;
  try{await save(v);}catch(error){
    if(before)data.picks[v.id]=before;else delete data.picks[v.id];
    renderCard();populate();choosing=false;return;
  }
  const next=d && index>=0 ? all.slice(index+1).find(item=>!mark(item).decision) : null;
  if(next) go(next.id,true);
  else {renderCard(); populate();status(d ? "הבחירה נשמרת. הגעת לסוף התיקייה." : "הסימון בוטל.");}
  choosing=false;
}
function sectionItems() {return data.items.filter(v=>v.section===section && (!folder || v.group===folder));}
function listed() {
  const query=el("search").value.trim().toLocaleLowerCase("he");
  return sectionItems().filter(v=>(v.title+" "+v.code+" "+v.about).toLocaleLowerCase("he").includes(query) &&
    (!el("undecided").checked || (!v.locked && !mark(v).decision)));
}
function go(id,scroll=false) {
  pending(); focus=id; currentPic=0; currentVariant=data.picks[id]?.variant||""; renderCard(); populate();
  if(scroll) el("card").scrollIntoView({block:"start"});
}
function populate() {
  refreshSavedSummary();
  const all=listed(); const selected=sectionItems();
  const groups=[...new Set(data.items.filter(v=>v.section===section).map(v=>v.group).filter(Boolean))];
  const groupSelect=el("folder");
  groupSelect.replaceChildren(...[["","כל התיקיות"],...groups.map(name=>[name,name])].map(([id,name])=>{const o=element("option","",name);o.value=id;return o;}));
  groupSelect.value=folder;
  const counts={keep:0,archive:0,recycle:0};
  selected.forEach(v=>{const d=mark(v).decision;if(d)counts[d]++;});
  const count=counts.keep+counts.archive+counts.recycle;
  el("counts").textContent=section==="final"?"לעיון · הגרסאות שאושרו":`${count} מתוך ${selected.length} סומנו · ${counts.keep} נשארו · ${counts.archive} לארכיון · ${counts.recycle} לסל`;
  el("prog").style.width=(section==="final"?100:100*count/Math.max(1,selected.length))+"%";
  el("pos").textContent=`${all.length} דגמים בתצוגה`;
  const list=el("rows"); list.replaceChildren();
  all.forEach(v=>{
    const b=button("",()=>go(v.id,true),"row");
    if (v.id===focus) b.setAttribute("aria-current","true");
    b.append(element("span","n",v.code),element("span","rowtitle",v.title),element("span","chip "+(mark(v).decision||"open"),v.locked?"סופי":labels[mark(v).decision]));
    list.append(b);
  });
  if(!all.length) list.append(element("p","blurb","אין דגמים מתאימים לחיפוש הזה."));
  el("jump").replaceChildren(...all.map(v=>{const o=element("option","",v.code+" · "+v.title);o.value=v.id;return o;}));
  if(all.some(v=>v.id===focus)) el("jump").value=focus;
  const i=all.findIndex(v=>v.id===focus);
  el("prev").disabled=i<=0;
  el("next").disabled=i<0||i===all.length-1;
  el("finish").textContent=data.finished?"הסינון סומן כמוכן לבדיקה":"סיימתי לסמן";
  el("finish").disabled=data.finished||!Object.values(data.picks).some(p=>p.decision);
}
function statBlock(v, stats) {
  const block=el("readings");
  if(!block) return;
  const toHours= (x) => { const mins=Math.round(x*60);return `${Math.floor(mins/60)}:${String(mins%60).padStart(2,"0")}`; };
  const info = [
    ["זמן הדפסה",v.hours ? (v.time_source==="הערכה"?"כ־":"")+toHours(v.hours)+" שעות" : "טרם תועד"],
    [stats.height ? "גובה גוף" : "מידה מרבית",stats.height || v.max_size ? (stats.height || v.max_size)+" מ״מ" : "טרם נמדדה"],
    ["משקל",stats.grams ? (stats.grams_how==="הערכה"?"כ־":"")+stats.grams+" גרם" : "טרם נמדד"],
    ["עלות ייצור",stats.cost != null ? (stats.grams_how==="הערכה"||v.time_source==="הערכה"?"כ־":"")+stats.cost.toFixed(2)+" ₪" : "חסר זמן או משקל"]
  ];
  block.replaceChildren(...info.map(([title,value])=>{const n=element("div");n.append(element("dt","",title),element("dd","",value));return n;}));
}
function renderCard() {
  const v=data.items.find(x=>x.id===focus);
  const card=el("card"); card.replaceChildren();
  if(!v) return;
  const variant=v.variants?.find(x=>x.id===currentVariant) || v.variants?.[0];
  const shown=variant ? {...v,...variant} : v;
  const photo=shown.pics[currentPic]||shown.pics[0];
  const stage=element("div","stage");
  const photoButton=button("",()=>{el("zoomImage").src=photo.src;el("zoomImage").alt=v.title+" · "+photo.label;el("zoom").showModal();},"openphoto");
  photoButton.setAttribute("aria-label","הגדלת תמונה · "+photo.label);
  const im=element("img");im.src=photo.src;im.alt=v.title+" · "+photo.label;
  if(photo.label==="אין תמונה") stage.append(element("p","missing-photo","לא נמצאה תמונה לתיקייה הזאת"));
  im.onerror=()=>stage.replaceChildren(element("p","blurb","אין תצוגה זמינה לקובץ הזה."));
  photoButton.append(im); stage.append(photoButton);
  const body=element("div","body");
  const header=element("div","vid");
  header.append(element("div","",v.code),element("span","chip "+(mark(v).decision||"open"),v.locked?"גרסה סופית":labels[mark(v).decision]));
  body.append(header,element("h2","model-title",v.title));
  if(v.variants?.length){
    const labelText=v.variant_label||"מידה וסוג סגירה";
    const label=element("label","note",labelText);
    const select=element("select");select.setAttribute("aria-label","בחירת "+labelText);
    v.variants.forEach(opt=>{const node=element("option","",opt.label+" · "+opt.code);node.value=opt.id;select.append(node);});
    select.value=shown.id;
    select.addEventListener("change",()=>{
      currentVariant=select.value;currentPic=0;
      renderCard();
    });
    label.append(select);body.append(label);
    const savedVariant=v.variants.find(opt=>opt.id===mark(v).variant);
    if(mark(v).decision && !savedVariant)
      body.append(element("p","blurb","הסימון הקודם נשמר ללא גרסה מזוהה. כדי לשייך אותו לגרסה מסוימת יש לבחור החלטה מחדש."));
    if(mark(v).decision && savedVariant && savedVariant.id!==shown.id)
      body.append(element("p","blurb",`הסימון הקודם שייך לגרסה: ${savedVariant.label} · ${savedVariant.code}. כדי לסמן את הגרסה המוצגת יש לבחור החלטה מחדש.`));
  }
  const pictures=element("div","tabs");
  const seenLabels=new Set();
  shown.pics.forEach((p,i)=>{
    const label=seenLabels.has(p.label)?p.label+" נוסף":p.label;
    seenLabels.add(p.label);
    const b=button(label,()=>{currentPic=i;renderCard();});
    b.setAttribute("aria-pressed",String(currentPic===i));pictures.append(b);
  });
  const stats=element("dl","stats");stats.id="readings";
  body.append(element("p","blurb",shown.about),stats);
  const oldPicks=earlierPicks(v);
  if(oldPicks.length){
    const notice=element("div","previous-picks");
    notice.append(element("b","","סימונים קודמים שקשורים לפריט הזה"));
    for(const old of oldPicks){
      notice.append(element("p","",`${old.code ? old.code+" · " : ""}${labels[old.decision] || "הערה"}${old.note ? " · "+old.note : ""}`));
    }
    notice.append(element("p","","אפשר לבחור מחדש עבור הגרסה שמוצגת."));
    body.append(notice);
  }
  if(!v.locked){
    const field=element("label","note","הערה לדגם");
    const note=element("textarea");note.rows=2;note.value=mark(v).note;note.maxLength=2500;note.placeholder="מה לשמור או לתקן";
    note.addEventListener("input",()=>{
      editRevision++;
      data.picks[v.id]={...mark(v),note:note.value};
      if(data.finished){data.finished=false;populate();}
      if(timer) clearTimeout(timer.timeout);
      timer={item:v,timeout:setTimeout(pending,340)};
    });
    field.append(note);
    const actions=element("div","decide");
    for(const d of ["keep","archive","recycle"]){
      const b=button(labels[d],()=>choose(v,d),d);
      b.setAttribute("aria-pressed",String(d===mark(v).decision && (!v.variants?.length || mark(v).variant===shown.id)));actions.append(b);
    }
    if(mark(v).decision) actions.append(button("בטל סימון",()=>choose(v,""),"undo"));
    body.append(field,actions);
  }
  const gallery=element("div","gallery");gallery.append(stage,pictures);
  card.append(gallery,body);
  statBlock(shown,values.get(shown.id)||shown);
  if (!values.has(shown.id)) request("/api/stats/"+shown.id).then(s=>{values.set(shown.id,s);if(v.id===focus && (!currentVariant || currentVariant===shown.id))statBlock(shown,s);}).catch(()=>{});
}
async function boot() {
  try {
    const [catalog,storedDraft]=await Promise.all([request("/api/catalog"),request("/api/draft")]);
    Object.assign(data,catalog,storedDraft);
    for(const item of data.items){
      modelInfo.set(item.id,item);
      modelParents.set(item.id,item.id);
      for(const option of item.variants||[]){modelInfo.set(option.id,{...item,...option,title:option.title||item.title});modelParents.set(option.id,item.id);}
    }
    await preserveRetiredVariantChoices();
    const excluded=new Set(data.excludedFromReview||[]);
    data.items=data.items.filter(item=>!excluded.has(item.id));
    window.ReviewDraftStore.subscribe(async()=>{
      if(timer)return;
      const lastRevision=revision;
      const lastEdit=editRevision;
      try{await queue;const state=await draft();if(timer || lastEdit!==editRevision || lastRevision!==revision)return;data.picks=state.picks;data.finished=state.finished;renderCard();populate();}
      catch(error){status(error.message);}
    });
    if(!data.sections[section]) section=Object.keys(data.sections)[0];
    for (const [id,label] of Object.entries(data.sections)) {
      const n=section === id ? sectionItems().length : data.items.filter(v=>v.section===id).length;
      const b=button(`${label} (${n})`,()=>{
        pending();section=id;folder="";el("search").value="";el("undecided").checked=false;
        el("familyTitle").textContent=label;
        el("groups").querySelectorAll("button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.section===section)));
        go(sectionItems()[0]?.id);
      });
      b.dataset.section=id;b.setAttribute("aria-pressed",String(id===section));el("groups").append(b);
    }
    for(const k of ["search","undecided"]) el(k).addEventListener("input",()=>{if(!listed().some(v=>v.id===focus))go(listed()[0]?.id);else populate();});
    el("jump").addEventListener("change",()=>go(el("jump").value));
    el("folder").addEventListener("change",()=>{folder=el("folder").value;go(listed()[0]?.id);});
    el("next").addEventListener("click",()=>go(listed()[listed().findIndex(v=>v.id===focus)+1]?.id,true));
    el("prev").addEventListener("click",()=>go(listed()[listed().findIndex(v=>v.id===focus)-1]?.id,true));
    el("finish").addEventListener("click",async()=>{
      pending();
      try{await queue;await request("/api/finish","POST",{});data.finished=true;populate();status("הסימונים סומנו כמוכנים לבדיקה. אפשר להמשיך לעדכן.");}
      catch(e){status(e.message);}
    });
    el("closeZoom").addEventListener("click",()=>el("zoom").close());
    go(sectionItems()[0]?.id);
  } catch(e){status(e.message);}
}
boot();
