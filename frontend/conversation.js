/* Patient-scoped conversation. Only an explicitly submitted turn goes to Cohere. */
const conversationLanguages = {hi:['Hindi','hi-IN'], gu:['Gujarati','gu-IN'], pa:['Punjabi','pa-IN'], fr:['French','fr-CA'], es:['Spanish','es-ES']};
const pendingTranslations = new WeakSet();
let stopDictation = null;
function closeConversationInput() {
  stopDictation?.();
  window.speechSynthesis?.cancel();
}

function mountConversation(p, host) {
  const session = p.conversation ||= {language:'hi', speaker:'clinician', draft:'', turns:[]};
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  host.innerHTML = `<div class="panel-head"><h2>Conversation</h2><label>Patient language
    <select class="language-picker">${Object.entries(conversationLanguages).map(([code,[name]])=>`<option value="${code}">${name}</option>`).join('')}</select></label></div>
    <div class="conversation-log" role="log" aria-label="Bilingual conversation"></div>
    <form class="conversation-composer"><fieldset><legend>Speaker</legend><label><input type="radio" name="speaker" value="clinician"> Clinician</label><label><input type="radio" name="speaker" value="patient"> Patient</label></fieldset>
    <label class="turn-label"></label><textarea id="turnText" maxlength="3000" rows="2" required></textarea>
    <div class="turn-actions"><button type="button" class="button dictate">Dictate</button><button class="button primary translate">Translate</button></div>
    <small>Dictation sends audio to Cohere for English, French and Spanish. Other languages use browser dictation when available. Review the transcript before sending it to Cohere for translation. Verify meaning before clinical use.</small>
    <div class="turn-status" role="status"></div></form>`;
  const get = selector => host.querySelector(selector);
  const log=get('.conversation-log'), input=get('textarea'), language=get('select'), status=get('.turn-status');
  const radios=Array.from(host.querySelectorAll('[name=speaker]'));
  let listening=false, phase='', capture=null;
  const languageCode=()=>session.speaker==='clinician'?'en':session.language;
  const sharedTranscription=()=>['en','fr','es'].includes(languageCode());
  function paintLog() {
    log.replaceChildren();
    if (!session.turns.length) {log.textContent='Translated messages will appear here.'; return;}
    for (const turn of session.turns) {
      const clinician=turn.speaker==='clinician', [name,locale]=conversationLanguages[turn.language];
      const bubble=document.createElement('article');
      bubble.className='turn '+turn.speaker;
      const original=document.createElement('p'), translation=document.createElement('p');
      original.lang=clinician?'en':turn.language; translation.lang=clinician?turn.language:'en';
      original.textContent=turn.text; translation.textContent=turn.translation;
      const title=document.createElement('strong'), target=document.createElement('small');
      title.textContent=clinician?'Clinician · English':'Patient · '+name;
      target.textContent=clinician?name:'English';
      bubble.append(title,original,target,translation);
      if(window.speechSynthesis){
        const play=document.createElement('button');play.type='button';play.className='text-button';play.textContent='Read translation aloud';
        play.onclick=()=>{speechSynthesis.cancel();const speech=new SpeechSynthesisUtterance(turn.translation);speech.lang=clinician?locale:'en-US';speech.onerror=()=>{if(host.isConnected)status.textContent='Playback unavailable for this language.'};speechSynthesis.speak(speech);};bubble.append(play);
      }
      log.append(bubble);
    }
    log.scrollTop=log.scrollHeight;
  }
  function controls() {
    const busy=pendingTranslations.has(p), locked=busy||listening;
    language.value=session.language; language.disabled=locked||Boolean(session.draft.trim());
    radios.forEach(r=>{r.checked=r.value===session.speaker;r.disabled=language.disabled;});
    const clinician=session.speaker==='clinician', name=conversationLanguages[session.language][0];
    get('.turn-label').htmlFor=input.id; get('.turn-label').textContent=(clinician?'English → '+name:name+' → English');
    input.readOnly=locked;get('.translate').disabled=locked||!session.draft.trim()||session.draft.length>3000;
    get('.translate').textContent=busy?'Translating…':'Translate';
    get('.dictate').hidden=!sharedTranscription()&&!Recognition;get('.dictate').disabled=busy||phase==='starting'||phase==='transcribing';
    get('.dictate').textContent=phase==='transcribing'?'Transcribing…':listening?'Finish dictation':'Dictate';
  }
  input.value=session.draft;input.placeholder='Enter a message';
  input.oninput=()=>{session.draft=input.value;controls();};
  language.onchange=()=>{session.language=language.value;persist();controls();};
  radios.forEach(r=>r.onchange=()=>{session.speaker=r.value;status.textContent='';controls();});
  async function recordTurn() {
    if (capture) { await capture.finish(); return; }
    const token={abort:new AbortController()};
    const lang=languageCode();
    capture=token; listening=true; phase='starting';
    const clear=()=>{if(capture!==token)return; capture=null; listening=false; phase=''; stopDictation=null; controls();};
    stopDictation=()=>{token.abort.abort();token.recorder?.cancel();clear();};
    controls();status.textContent='Opening microphone…';
    try {
      const [{VoiceRecorder,convertToWav},{voiceClient}]=await Promise.all([import('./voice-recorder.mjs'),import('./voice-client.mjs')]);
      const config=await voiceClient.config();
      if(capture!==token)return;
      const recorder=token.recorder=new VoiceRecorder({maxSeconds:config.max_seconds});
      token.finish=async()=>{
        if(capture!==token||phase==='transcribing')return;
        phase='transcribing';controls();status.textContent='Transcribing audio…';
        try {
          const raw=await recorder.stop();
          if(!raw)throw new Error('No audio captured. Try again or type your message.');
          const wav=await convertToWav(raw,config.max_seconds);
          if(capture!==token)return;
          const turn_id=crypto.randomUUID(), request_id=crypto.randomUUID();
          const result=await voiceClient.transcribe(wav,{turn_id,request_id,language:lang},token.abort.signal);
          if(capture!==token)return;
          const text=[session.draft,result.text].filter(Boolean).join(' ');
          input.value=session.draft=text;
          status.textContent=text.length>3000?'Shorten the transcript to 3,000 characters before translating.':'Review the transcript, then select Translate.';
        } catch(error){if(capture===token)status.textContent=error.message;}
        finally{clear();}
      };
      const started=await recorder.start({onLevel:()=>{},onLimit:token.finish,onFailure:error=>{if(capture===token){status.textContent=error.message;stopDictation();}}});
      if(started&&capture===token){phase='recording';controls();status.textContent='Recording… Select Finish dictation to transcribe.';}
    } catch(error){if(capture===token){status.textContent=error.message;clear();}}
  }
  get('.dictate').onclick=()=>{
    if(sharedTranscription()){
      if(activeCapture||scribeTimer){status.textContent='Stop the session recording before dictating.';return;}
      return recordTurn();
    }
    if(listening){recognition.stop();return;}
    if(activeCapture||scribeTimer){status.textContent='Stop the recording or sample transcript before dictating.';return;}
    recognition=new Recognition();const current=recognition;
    current.lang=session.speaker==='clinician'?'en-US':conversationLanguages[session.language][1];
    current.interimResults=false; current.continuous=false;
    stopDictation=()=>{current.onresult=current.onend=current.onerror=null;current.abort();stopDictation=null;listening=false;};
    current.onresult=e=>{session.draft=[session.draft,e.results[0][0].transcript].filter(Boolean).join(' ').slice(0,3000);input.value=session.draft;status.textContent='Review the text, then select Translate.';};
    current.onerror=()=>{status.textContent='Dictation unavailable. Type your message or try again.';};
    current.onend=()=>{listening=false;stopDictation=null;controls();};
    try{current.start();listening=true;status.textContent='Listening…';controls();}catch{current.onend();status.textContent='Microphone unavailable. Type your message.';}
  };
  let recognition;
  get('form').onsubmit=async event=>{
    event.preventDefault();if(listening||pendingTranslations.has(p)||!session.draft.trim())return;
    const turn={speaker:session.speaker,language:session.language,text:session.draft.trim()};
    pendingTranslations.add(p);status.textContent='';controls();
    try{
      const result=await api('/translate',{speaker:turn.speaker,patient_language:turn.language,text:turn.text});
      session.turns.push({...turn,translation:result.translation});session.draft='';session.speaker=turn.speaker==='clinician'?'patient':'clinician';persist();
    }catch(error){session.error=error.message;}
    finally{
      pendingTranslations.delete(p);
      if(selectedId===p.id && activeTab==='encounter')document.querySelector('.conversation-panel')?.dispatchEvent(new Event('turnupdated'));
    }
  };
  host.addEventListener('turnupdated',()=>{input.value=session.draft;status.textContent=session.error||'';delete session.error;paintLog();controls();});
  paintLog();controls();
}
