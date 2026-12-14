/* Clinician tools: patient-scoped Scribe, local audio and review checklist. */
let scribeTimer = null;
let activeCapture = null;
let captureRequest = 0;
let toolUrls = [];
let audioDatabase;
const transientAudio = new Map();

function audioDb() {
  if (!audioDatabase) audioDatabase = new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('Audio storage unavailable'));
    const request = indexedDB.open('better-audio-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('clips');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return audioDatabase;
}
async function putAudio(id, blob) {
  transientAudio.set(id, blob);
  try {
    const db = await audioDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('clips', 'readwrite');
      tx.objectStore('clips').put(blob, id);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
    return true;
  } catch { return false; }
}
async function getAudio(id) {
  if (transientAudio.has(id)) return transientAudio.get(id);
  try {
    const db = await audioDb();
    return await new Promise((resolve, reject) => {
      const request = db.transaction('clips').objectStore('clips').get(id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch { return null; }
}
function cleanupToolUrls() { toolUrls.forEach(url => URL.revokeObjectURL(url)); toolUrls = []; }
function stopClinicianTools() {
  closeConversationInput();
  captureRequest++;
  if (scribeTimer) {
    clearInterval(scribeTimer.timer);
    const owner = patients.find(p => p.id === scribeTimer.patientId);
    if (owner?.scribe) owner.scribe.status = 'Stopped';
    scribeTimer = null;
    persist();
  }
  if (activeCapture && activeCapture.recorder.state !== 'inactive') activeCapture.recorder.stop();
  if (activeCapture) activeCapture.stream.getTracks().forEach(track => track.stop());
}
function scribeFor(p) {
  if (!p.scribe) p.scribe = {
    transcript: [], language: 'en', status: 'Ready',
    soap: {
      s: p.reason,
      o: snapshotFacts(p).map(([key, value]) => `${key}: ${value}`).join('\n'),
      a: '', p: ''
    }
  };
  return p.scribe;
}
function renderScribe(p, host) {
  const s = scribeFor(p);
  if (!activeCapture && !scribeTimer && ['Recording','Demo playing'].includes(s.status)) s.status='Ready';
  host.innerHTML = `<div class="scribe-layout"><div class="stack">
    <section class="panel"><div class="panel-head"><div><h2>Session recording</h2></div><span class="record-status" id="scribeStatus" role="status">${escapeHtml(s.status)}</span></div>
      <div class="card-body"><div class="voice-toolbar"><button class="button primary" id="recordAudio">● Record audio</button><button class="button" id="demoScribe">${s.demoComplete?'Replay demo':'Play sample transcript'}</button><button class="button" id="stopScribe" disabled>Stop</button></div>
      <p class="tool-hint">Record audio saves microphone audio locally with playback. Use Conversation for live dictation and translation.</p>
      <label class="language-control">Demo language preview <select id="scribeLanguage"><option value="en">English</option><option value="hi">Hindi → English</option><option value="gu">Gujarati → English</option></select></label>
      <div class="transcript-box" id="scribeTranscript" role="log" aria-label="Encounter transcript" aria-live="polite"></div>
      <div class="scribe-detection" id="scribeDetection" role="status"></div>
      <button class="text-button" id="copyTranscript" style="margin-top:12px" ${s.transcript.length?'':'disabled'}>Copy transcript to session draft →</button></div>
    </section>
    <section class="panel"><div class="panel-head"><div><h2>Recorded audio</h2><p>Only recordings for ${escapeHtml(p.name)}</p></div><span class="pill">Local browser storage</span></div><div class="card-body" id="audioClips"></div></section>
  </div><div class="stack"><section class="panel"><div class="panel-head"><div><h2>Draft note · SOAP</h2><p>Clinician-editable. Confirm before filing.</p></div><span class="pill">Draft</span></div><form id="soapForm"><div class="card-body soap-editor">
    ${[['s','Subjective','Symptoms and history'],['o','Objective','Observations and investigation results'],['a','Assessment','Your clinical assessment and uncertainty'],['p','Plan','Your reviewed next steps']].map(([key,title,hint])=>`<label><span><b>${key.toUpperCase()}</b> ${title}</span><textarea id="soap-${key}" rows="${key==='o'?5:3}" maxlength="12000" placeholder="${hint}">${escapeHtml(s.soap[key])}</textarea></label>`).join('')}
    <label class="consent-check"><input type="checkbox" id="soapConfirm" required> I reviewed and edited this draft for ${escapeHtml(p.name)}.</label><div class="editor-actions"><button class="button primary" type="submit">Sign & file note</button><button class="button" type="button" id="soapToDraft">Copy to session draft</button></div><p class="tool-hint">Filing a note updates the chart and requires renewed assessment review.</p>
    </div></form></section></div></div>`;
  $('#scribeLanguage').value = s.language;
  $('#scribeLanguage').onchange = e => { s.language = e.target.value; persist(); paintTranscript(p); };
  ['s','o','a','p'].forEach(key => $('#soap-'+key).oninput = e => { s.soap[key] = e.target.value; persist(); });
  $('#demoScribe').onclick = () => startDemoScribe(p);
  $('#recordAudio').onclick = () => startLocalRecording(p);
  $('#stopScribe').onclick = () => { stopClinicianTools(); if (activeTab==='encounter' && selectedId===p.id) paintScribeStatus('Stopped'); };
  $('#copyTranscript').onclick = () => {
    appendEncounterDraft(p, s.transcript.map(line=>`${line.speaker}: ${line.text}`).join('\n'));
    focusSessionDraft(p); toast('Transcript copied to this patient’s session draft.');
  };
  $('#soapToDraft').onclick = () => { appendEncounterDraft(p, soapText(s)); focusSessionDraft(p); toast('SOAP draft copied to session notes.'); };
  $('#soapForm').onsubmit = e => {
    e.preventDefault();
    if (!$('#soapConfirm').checked || !Object.values(s.soap).some(value=>value.trim())) return;
    stopClinicianTools();
    p.revision++;
    p.notes.push({type:'Signed SOAP note',text:soapText(s),time:new Date().toISOString(),revision:p.revision,
      transcript: structuredClone(s.transcript), recordingIds:(p.recordings||[]).map(clip=>clip.id)});
    p.confirmed=false; p.completed=false; persist(); activeTab='assessment'; render();
    toast('SOAP note filed for '+p.name+'. Review the updated assessment.');
  };
  paintTranscript(p);
  loadRecordingPlayers(p);
}
function soapText(s) { return ['s','o','a','p'].map(key=>`${key.toUpperCase()}: ${s.soap[key].trim()||'Not documented'}`).join('\n\n'); }
function focusSessionDraft(p) {
  const editor = document.getElementById('encounterNote');
  editor.value = drafts[p.id].text;
  editor.focus();
  editor.setSelectionRange(editor.value.length, editor.value.length);
}
function appendEncounterDraft(p, text) {
  const draft = drafts[p.id] || {text:'',type:'Session note'};
  draft.text = [draft.text,text].filter(Boolean).join('\n\n');
  drafts[p.id] = draft;
}
function paintScribeStatus(text, running=false) {
  if (!$('#scribeStatus')) return;
  $('#scribeStatus').textContent=text;
  $('#scribeStatus').classList.toggle('recording',running);
  $('#recordAudio').disabled=running;
  $('#demoScribe').disabled=running;
  $('#stopScribe').disabled=!running;
}
function paintTranscript(p) {
  if (selectedId!==p.id || activeTab!=='encounter' || !$('#scribeTranscript')) return;
  const s=scribeFor(p);
  $('#scribeTranscript').innerHTML=s.transcript.length?s.transcript.map(line=>`<div class="transcript-line"><strong>${escapeHtml(line.speaker)}</strong>${line.original?.[s.language]?`<small lang="${s.language}">${escapeHtml(line.original[s.language])}</small>`:''}<p>${escapeHtml(line.text)}</p></div>`).join(''):'<div class="transcript-empty"><span aria-hidden="true">♩</span><p>Your encounter transcript will appear here.</p><small>Start the demo to preview transcription and note preparation.</small></div>';
  $('#scribeTranscript').scrollTop=$('#scribeTranscript').scrollHeight;
  $('#copyTranscript').disabled=!s.transcript.length;
  $('#scribeDetection').textContent=s.transcript.some(line=>line.troponin)?'Chart match: repeat hs-troponin I 342 ng/L at 3 h is already in the supplied case. No duplicate observation added.':'';
}
function startDemoScribe(p) {
  if (activeCapture) return;
  stopClinicianTools();
  const s=scribeFor(p); s.transcript=[]; s.demoComplete=false; s.status='Demo playing';
  const lines=p.id==='shah-demo'?[
    {speaker:'Physician',text:'How are you feeling right now, Mr. Shah?'},
    {speaker:'Patient',text:'Still a bit short of breath. The sweating has calmed down.',original:{hi:'अभी भी थोड़ी साँस फूल रही है। पसीना कम हो गया है।',gu:'હજી પણ થોડો શ્વાસ ચડે છે. પરસેવો ઓછો થયો છે.'}},
    {speaker:'Physician',text:'Any pressure or pain in your chest, arm, or jaw?'},
    {speaker:'Patient',text:'No pain. Just feel very tired.',original:{hi:'दर्द नहीं है। बस बहुत थकान है।',gu:'દુખાવો નથી. માત્ર ખૂબ થાક લાગે છે.'}},
    {speaker:'Nurse',text:'The repeat troponin is 342 ng/L at three hours; it is already recorded in the chart.',troponin:true},
    {speaker:'Physician',text:'I will review the results and document my assessment.'}
  ]:[
    {speaker:'Physician',text:`Let us review your concern today, ${p.name}.`},
    {speaker:'Clinician summary',text:`Recorded presenting concern: ${p.reason}.`},
    {speaker:'Physician',text:'I will verify the history and investigation results before completing the assessment.'}
  ];
  let index=0;
  const tick=()=>{
    if(index<lines.length){s.transcript.push(lines[index++]);paintTranscript(p);}
    if(index===lines.length){clearInterval(scribeTimer.timer);scribeTimer=null;s.demoComplete=true;s.status='Demo complete';persist();if(selectedId===p.id&&activeTab==='encounter')paintScribeStatus(s.status);}
  };
  paintTranscript(p);paintScribeStatus('Demo playing · no microphone',true);
  scribeTimer={patientId:p.id,timer:setInterval(tick,1100)};tick();
}
async function startLocalRecording(p) {
  closeConversationInput();
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {toast('Audio recording is not supported in this browser. The demo scribe is available.');return;}
  if (activeCapture) return;
  stopClinicianTools();
  const request=++captureRequest;
  paintScribeStatus('Requesting microphone access',true);
  let stream;
  try {
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if(request!==captureRequest || selectedId!==p.id || activeTab!=='encounter'){stream.getTracks().forEach(track=>track.stop());return;}
    const recorder=new MediaRecorder(stream),chunks=[];
    const startedAt=Date.now();
    activeCapture={patientId:p.id,recorder,stream};
    recorder.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
    recorder.onstop=async()=>{
      stream.getTracks().forEach(track=>track.stop());
      if(activeCapture?.recorder===recorder)activeCapture=null;
      if(!chunks.length){if(selectedId===p.id&&activeTab==='encounter')paintScribeStatus('No audio captured');return;}
      if(!patients.includes(p))return;
      const blob=new Blob(chunks,{type:recorder.mimeType||chunks[0].type});
      const id=p.id+'-'+crypto.randomUUID();
      const stored=await putAudio(id,blob);
      // A reset can remove the record while an async recording is being saved.
      if(!patients.includes(p))return;
      p.recordings=p.recordings||[];
      p.recordings.push({id,time:new Date(startedAt).toISOString(),duration:Math.max(1,Math.round((Date.now()-startedAt)/1000)),type:blob.type,stored});
      scribeFor(p).status='Audio saved';persist();
      if(selectedId===p.id&&activeTab==='encounter'){paintScribeStatus('Audio saved · transcription not connected');loadRecordingPlayers(p);}
      toast(stored?'Recording saved locally for '+p.name+'.':'Recording available this session. Browser audio storage is unavailable; download to keep it.');
    };
    recorder.onerror=()=>{stream.getTracks().forEach(track=>track.stop());if(recorder.state!=='inactive')recorder.stop();if(activeCapture?.recorder===recorder)activeCapture=null;if(selectedId===p.id&&activeTab==='encounter')paintScribeStatus('Recording failed');toast('Microphone recording failed. Try again or use the demo scribe.');};
    recorder.start();scribeFor(p).status='Recording';paintScribeStatus('Recording · microphone active',true);
  } catch(error) {
    stream?.getTracks().forEach(track=>track.stop());
    if(request!==captureRequest)return;
    paintScribeStatus('Microphone unavailable');
    toast(error.name==='NotAllowedError'?'Microphone permission was declined. You can still use demo scribe or type notes.':'Could not open the microphone. Check that it is connected and available.');
  }
}
async function loadRecordingPlayers(p) {
  const container=$('#audioClips');if(!container)return;
  const clips=p.recordings||[];
  container.innerHTML=clips.length?clips.map(clip=>`<div class="audio-clip" data-audio-id="${escapeHtml(clip.id)}"><strong>${new Date(clip.time).toLocaleString()}</strong><small>${clip.duration}s · ${clip.stored?'Saved on this browser':'Session only'}</small><div class="audio-player">Loading audio…</div></div>`).join(''):'<p class="muted" style="font-size:12px">No audio recorded for this patient yet.</p>';
  for(const clip of clips){
    const blob=await getAudio(clip.id);
    if(selectedId!==p.id||activeTab!=='encounter'||$('#audioClips')!==container)return;
    const player=Array.from(container.querySelectorAll('[data-audio-id]')).find(el=>el.dataset.audioId===clip.id)?.querySelector('.audio-player');
    if(!player)continue;
    if(!blob){player.textContent='Audio is no longer available in this browser.';continue;}
    const url=URL.createObjectURL(blob);toolUrls.push(url);
    const extension=blob.type.includes('mp4')?'m4a':blob.type.includes('ogg')?'ogg':'webm';
    player.innerHTML=`<audio controls src="${url}" aria-label="Recording for ${escapeHtml(p.name)}"></audio><a class="text-button" href="${url}" download="${escapeHtml(p.id)}-recording.${extension}">Download audio</a>`;
  }
}

function mountClinicianTools(p) {
  if(activeTab==='assessment'){
    const right=$('#patientContent .workspace-grid > .stack:last-child');
    if(right){right.insertAdjacentHTML('beforeend',driversMarkup(p));}
  }

}
async function resetAudioStorage(){
  transientAudio.clear();
  try{const db=await audioDb();await new Promise((resolve,reject)=>{const tx=db.transaction('clips','readwrite');tx.objectStore('clips').clear();tx.oncomplete=resolve;tx.onerror=tx.onabort=()=>reject(tx.error);});}catch{}
}
window.addEventListener('pagehide',stopClinicianTools);

