(function () {
  "use strict";
  const KEY = "keterimon-bank-review-v1";
  const BACKUP = "keterimon-bank-review-v2-backup";
  const LEGACY_BACKUPS = [BACKUP, "review-v2-backup", KEY + "-before-source-migration"];
  const DB_NAME = "keterimon-review-drafts";
  const listeners = new Set();
  const info = {mode:"unavailable", recovered:0, warning:""};
  let database, serial = Promise.resolve(), lastState;
  const copy = value => JSON.parse(JSON.stringify(value));
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const empty = () => ({picks:{}, finished:false});
  const errorMessage = "לא ניתן לשמור בדפדפן הזה. הבחירה לא נשמרה.";

  function safeObject(value, depth) {
    if (depth > 30) throw new Error("קובץ הבחירות מורכב מדי.");
    if (!value || typeof value !== "object") return;
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) throw new Error("קובץ הבחירות אינו תקין.");
    for (const key of Object.keys(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error("קובץ הבחירות אינו תקין.");
      safeObject(value[key], depth + 1);
    }
  }
  function validate(value) {
    safeObject(value, 0);
    if (!value || typeof value !== "object" || Array.isArray(value) || !value.picks || typeof value.picks !== "object" || Array.isArray(value.picks)) throw new Error("קובץ הבחירות אינו תקין.");
    const ids = Object.keys(value.picks);
    if (ids.length > 20000 || JSON.stringify(value).length > 10000000) throw new Error("קובץ הבחירות גדול מדי.");
    for (const id of ids) {
      const pick = value.picks[id];
      if (!id || id.length > 1000 || !pick || typeof pick !== "object" || Array.isArray(pick) || (pick.decision !== undefined && typeof pick.decision !== "string") || !["", "keep", "archive", "recycle"].includes(pick.decision || "")) throw new Error("סימון בקובץ הבחירות אינו תקין.");
      if (pick.note !== undefined && typeof pick.note !== "string") throw new Error("הערה בקובץ הבחירות אינה תקינה.");
      if (pick.variant !== undefined && typeof pick.variant !== "string") throw new Error("גרסת דגם בקובץ הבחירות אינה תקינה.");
    }
    return copy({...value, finished:!!value.finished});
  }
  function readLocal(key) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw === null) return {present:false,raw};
      try {return {present:true,raw,value:validate(JSON.parse(raw))};}
      catch (error) {return {present:true,raw,error};}
    } catch (error) {return {present:false, error};}
  }
  function localCandidates() {
    return [KEY, ...LEGACY_BACKUPS].map(key => ({key, ...readLocal(key)}));
  }
  function covered(picks, id) {
    return own(picks, id) || Object.values(picks).some(pick => pick.previousFor === id);
  }
  function semantic(pick) {
    const raw=pick.conflictWith && pick.conflictOriginal && typeof pick.conflictOriginal==="object" ? pick.conflictOriginal : pick;
    const ignored=new Set(["updatedAt","revision","conflictWith","conflictOriginal","conflictSource","conflictAt","id","code","title","family","folder","previous"]);
    const fields={decision:raw.decision || "",note:raw.note || ""};
    for (const [key,value] of Object.entries(raw)) if (!ignored.has(key) && value!==undefined && !(["variant","sourceVariant"].includes(key) && value==="")) fields[key]=value;
    const ordered=value=>Array.isArray(value) ? value.map(ordered) : value && typeof value==="object" ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,ordered(value[key])])) : value;
    return JSON.stringify(ordered(fields));
  }
  function conflictKey(id,pick) {
    const text=semantic(pick);let a=2166136261,b=2246822507;
    for(let n=0;n<text.length;n++){a=Math.imul(a ^ text.charCodeAt(n),16777619);b=Math.imul(b ^ text.charCodeAt(n),3266489909);}
    return id+"::conflict::"+(a>>>0).toString(16).padStart(8,"0")+(b>>>0).toString(16).padStart(8,"0");
  }
  function retainedConflict(picks,id,pick) {
    return Object.values(picks).some(existing=>existing.conflictWith===id && semantic(existing)===semantic(pick));
  }
  function preserveConflict(state,id,pick,source) {
    if (retainedConflict(state.picks,id,pick)) return 0;
    const base=conflictKey(id,pick);let key=base,n=1;
    while(own(state.picks,key)) key=base+"-"+n++;
    state.picks[key]={...copy(pick),previousFor:id,conflictWith:id,conflictSource:source,conflictAt:Date.now(),conflictOriginal:copy(pick)};
    return 1;
  }
  function mergeMissing(target, source) {
    let added = 0;
    for (const [id, pick] of Object.entries(source.picks)) {
      if (!covered(target.picks, id)) {target.picks[id] = copy(pick); added++;}
    }
    return added;
  }
  function hasMissing(target, source) {
    return Object.entries(source.picks).some(([id,pick])=>!covered(target.picks,id) || (own(target.picks,id) && semantic(target.picks[id])!==semantic(pick) && !retainedConflict(target.picks,id,pick)));
  }
  function mergePrimary(target,source) {
    let added=mergeMissing(target,source);
    for (const [id,pick] of Object.entries(source.picks)) if (own(target.picks,id) && semantic(target.picks[id])!==semantic(pick)) added+=preserveConflict(target,id,pick,"legacy-local");
    return added;
  }
  function baseline(stored, candidates) {
    let result, recovered = 0;
    if (stored !== undefined) {
      try {result = validate(stored);} catch (error) { /* Try an independent valid copy below. */ }
    }
    const first = candidates.find(candidate => candidate.value);
    if (!result) {
      if (first) result = copy(first.value);
      else if (stored !== undefined || candidates.some(candidate => candidate.present)) throw new Error("נמצאו נתוני בחירות פגומים ללא גיבוי תקין. הנתונים לא שונו.");
      else result = empty();
    }
    for (const candidate of candidates) if (candidate.value) recovered += candidate.key===KEY ? mergePrimary(result,candidate.value) : mergeMissing(result, candidate.value);
    if ((!candidates[0].value || !candidates[0].present) && Object.keys(result.picks).length) recovered = Math.max(recovered, Object.keys(result.picks).length);
    return {state:result, recovered};
  }
  function mirror(state,observedPrimary) {
    const raw = JSON.stringify(state);
    let primary = false, backup = false;
    const latest=readLocal(KEY);
    if (!latest.value || latest.raw===observedPrimary || !hasMissing(state,latest.value)) {
      try {window.localStorage.setItem(KEY, raw); primary = true;} catch (error) { /* IndexedDB or the second local copy can remain durable. */ }
    }
    try {window.localStorage.setItem(BACKUP, raw); backup = true;} catch (error) { /* Report degraded redundancy below. */ }
    return {primary, backup};
  }
  function openDatabase() {
    if (database) return database;
    database = new Promise(resolve => {
      let request, settled = false;
      const finish = result => {if (settled) {if (result) result.close();return;} settled=true;clearTimeout(timer);resolve(result);};
      const timer = setTimeout(() => finish(null), 2000);
      try {
        if (!window.indexedDB) return finish(null);
        request = window.indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {if (!request.result.objectStoreNames.contains("states")) request.result.createObjectStore("states");};
        request.onsuccess = () => {const db=request.result;db.onversionchange=()=>db.close();finish(db);};
        request.onerror = () => finish(null);
        request.onblocked = () => finish(null);
      } catch (error) {finish(null);}
    });
    return database;
  }
  function enqueue(operation) {
    const pending = serial.catch(() => {}).then(operation);
    serial = pending;
    return pending;
  }
  function stamp(before, next, reason) {
    if (!reason) return next;
    const at = Math.max(Date.now(), Number(before.updatedAt || 0) + 1);
    for (const [id, pick] of Object.entries(next.picks)) {
      if (!own(before.picks,id) || JSON.stringify(before.picks[id]) !== JSON.stringify(pick)) pick.updatedAt = at;
    }
    next.updatedAt = at;
    next.revision = Number(before.revision || 0) + 1;
    return next;
  }
  function transaction(db, mutator, reason) {
    return new Promise((resolve, reject) => {
      let tx, answer, recovered=0, failure,observedPrimary;
      try {tx = db.transaction("states", "readwrite");}
      catch (error) {reject(new Error(errorMessage));return;}
      tx.oncomplete = () => resolve({state:answer,recovered,observedPrimary});
      tx.onabort = () => {const error=failure || new Error(errorMessage);if (!mutator && answer) {error.readableState=answer;error.observedPrimary=observedPrimary;}reject(error);};
      tx.onerror = () => { /* The abort event owns the failed acknowledgement. */ };
      const store = tx.objectStore("states");
      const request = store.get("current");
      request.onsuccess = () => {
        try {
          const candidates=localCandidates();observedPrimary=candidates[0].raw;
          const found = baseline(request.result,candidates);
          recovered = found.recovered;
          const before = copy(found.state);
          let next = copy(before);
          if (mutator) next = mutator(next) || next;
          answer = stamp(before, validate(next), reason);
          if (mutator && Object.keys(before.picks).length) {
            const key = "history:" + String(answer.revision).padStart(16,"0") + ":" + Date.now();
            store.put({at:Date.now(), reason:String(reason || "update"), state:before}, key);
          }
          if (mutator || JSON.stringify(request.result)!==JSON.stringify(answer)) store.put(answer, "current");
          const histories = store.getAllKeys(window.IDBKeyRange.bound("history:","history:\uffff"));
          histories.onsuccess = () => {for (const key of histories.result.slice(0,-20)) store.delete(key);};
        } catch (error) {failure=error;tx.abort();}
      };
    });
  }
  function emit(state) {
    for (const listener of listeners) {try {listener(copy(state));} catch (error) { /* A view listener does not undo a committed save. */ }}
  }
  let channel;
  try {channel = new window.BroadcastChannel("keterimon-review-drafts-v2");} catch (error) { /* Storage events still refresh other tabs. */ }
  async function operate(mutator, reason) {
    const db = await openDatabase();
    let result;
    if (db) {
      try {result = await transaction(db,mutator,reason);}
      catch (error) {
        if (mutator) throw error;
        let readable=error.readableState;
        if (!readable) {
          const candidates=localCandidates();
          if (!candidates.some(candidate=>candidate.value)) throw error;
          readable=baseline(undefined,candidates).state;
        }
        const local=mirror(readable,error.observedPrimary);
        info.mode=local.primary || local.backup ? "local" : "unavailable";
        info.warning=info.mode==="local" ? "הבחירות מוצגות מהעותק השמור, אך הגיבוי העצמאי אינו זמין." : errorMessage;
        lastState=copy(readable);
        return copy(lastState);
      }
      for (let retry=0;retry<3;retry++) {
        const latest=readLocal(KEY);
        if (latest.raw===result.observedPrimary) break;
        if (!latest.value || !hasMissing(result.state,latest.value)) break;
        result=await transaction(db,null,null);
      }
      const local = mirror(result.state,result.observedPrimary);
      info.mode = local.primary || local.backup ? "dual" : "indexeddb";
      info.warning = local.primary && local.backup ? "" : "הבחירות נשמרו, אך אחד מעותקי הגיבוי בדפדפן אינו זמין.";
    } else {
      const candidates=localCandidates();
      const found = baseline(undefined,candidates);
      const before = copy(found.state);
      let next = copy(before);
      if (mutator) next = mutator(next) || next;
      next = stamp(before,validate(next),reason);
      const local = mirror(next,candidates[0].raw);
      if (!local.primary && !local.backup) {
        info.mode="unavailable";info.warning=errorMessage;
        if (mutator) throw new Error(errorMessage);
      } else {
        info.mode="local";
        info.warning="הבחירות נשמרו בדפדפן, אך הגיבוי העצמאי אינו זמין. כדאי להוריד עותק גיבוי.";
      }
      result={state:next,recovered:found.recovered};
    }
    info.recovered = Math.max(info.recovered,result.recovered);
    lastState = copy(result.state);
    if (mutator) {emit(lastState);if (channel) channel.postMessage({changed:true});}
    return copy(lastState);
  }
  const load = () => enqueue(() => operate(null,null));
  const update = (mutator, reason) => {
    if (typeof mutator !== "function") return Promise.reject(new Error("לא הוגדר עדכון בחירות."));
    return enqueue(() => operate(mutator,reason || "update"));
  };
  function incomingState(value) {
    safeObject(value,0);
    if (value && value.picks) return validate(value);
    if (!value || !Array.isArray(value.items) || value.items.length>20000) throw new Error("קובץ הבחירות אינו תקין.");
    const picks = {};
    for (const item of value.items) {
      if (!item || typeof item.id!=="string" || own(picks,item.id)) throw new Error("מזהה בחירה חסר או כפול בקובץ.");
      picks[item.id]=copy(item);
    }
    return validate({picks,finished:!!value.finished});
  }
  async function importChoices(value) {
    const incoming=incomingState(value);
    let added=0,conflicts=0;
    const state=await update(current=>{
      for (const [id,pick] of Object.entries(incoming.picks)) {
        if (covered(current.picks,id)) {
          const existing=own(current.picks,id) ? current.picks[id] : Object.values(current.picks).find(previous=>previous.previousFor===id && semantic(previous)===semantic(pick));
          if (!existing || semantic(existing)!==semantic(pick)) {conflicts++;preserveConflict(current,id,pick,"import");}
          continue;
        }
        current.picks[id]=copy(pick);added++;
      }
      if (added) current.finished=false;
    },"import");
    return {state,added,conflicts};
  }
  function refreshOtherTab() {load().then(emit).catch(error=>{info.warning=error.message;});}
  if (channel) channel.onmessage=refreshOtherTab;
  window.addEventListener("storage",event=>{if (event.key===KEY || event.key===BACKUP) refreshOtherTab();});
  window.ReviewDraftStore = Object.freeze({
    load,update,importChoices,
    savePick(id,pick) {return update(state=>{state.picks[id]=copy(pick);state.finished=false;},"pick");},
    setFinished(finished) {return update(state=>{state.finished=!!finished;},"finish");},
    subscribe(listener) {listeners.add(listener);return ()=>listeners.delete(listener);},
    status() {return {...info};}
  });
})();
