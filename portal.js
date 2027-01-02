(function(){
 const authPanel=document.getElementById('auth-panel');
 const portalContent=document.getElementById('portal-content');
 const loginForm=document.getElementById('login-form');
 const loginMessage=document.getElementById('login-message');
 const loginButton=document.getElementById('login-submit');
 const registerForm=document.getElementById('register-form');
 const registerMessage=document.getElementById('register-message');
 const registerButton=document.getElementById('register-submit');
 if(!authPanel||!portalContent||!loginForm)return;
 const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

 let artistChatTimer=null, artistChatConversation="", artistChatLast="";
 function renderArtistChat(messages){
  const target=document.getElementById('artist-chat-messages');if(!target)return;
  messages.forEach(item=>{
   if(target.querySelector('[data-chat-id="'+CSS.escape(item.id)+'"]'))return;
   const bubble=document.createElement('div');bubble.className='nxt-chat-bubble '+(item.sender_role==='admin'?'from-team':'from-artist');bubble.dataset.chatId=item.id;
   const who=document.createElement('small');who.textContent=item.sender_role==='admin'?'NXT Records':'You';
   const body=document.createElement('p');body.textContent=item.message;
   const time=document.createElement('time');time.dateTime=item.created_at;time.textContent=new Date(item.created_at).toLocaleString('en-GB',{dateStyle:'short',timeStyle:'short'});
   bubble.append(who,body,time);target.append(bubble);artistChatLast=item.created_at;
  });
  target.scrollTop=target.scrollHeight;
 }
 async function pollArtistChat(){
  const status=document.getElementById('artist-chat-status');if(!status)return;
  try{
   const url='/api/artist/chat'+(artistChatLast?'?after='+encodeURIComponent(artistChatLast):'');
   const response=await fetch(url,{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load support chat.');
   artistChatConversation=data.conversation_id||artistChatConversation;
   renderArtistChat(Array.isArray(data.messages)?data.messages:[]);
   status.textContent='Connected · Replies update automatically.';
  }catch(error){status.textContent=error.message||'Chat connection interrupted. Retrying…';}
 }
 function startArtistChat(){
  const form=document.getElementById('artist-chat-form');if(!form||form.dataset.ready)return;form.dataset.ready='1';
  form.addEventListener('submit',async event=>{
   event.preventDefault();const input=document.getElementById('artist-chat-input'),button=form.querySelector('button');
   const message=input.value.trim();if(!message)return;button.disabled=true;
   try{
    const response=await fetch('/api/artist/chat',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({message})});
    const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Message could not be sent.');
    input.value='';if(data.message)renderArtistChat([data.message]);const status=document.getElementById('artist-chat-status');if(status)status.textContent='Message sent.';
   }catch(error){const status=document.getElementById('artist-chat-status');if(status)status.textContent=error.message||'Message could not be sent.';}
   finally{button.disabled=false;input.focus();}
  });
  pollArtistChat();artistChatTimer=setInterval(pollArtistChat,2500);
 }

 async function showAccount(){
  try{
   const response=await fetch('/api/artist/profile',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load your account.');
   authPanel.hidden=true;
   portalContent.hidden=false;
   const email=data.account?.email||'Artist account';
   const chip=document.getElementById('account-chip');
   if(chip)chip.innerHTML='<span class="avatar">N</span><span><b>'+escapeHtml(email)+'</b><small>Verified artist account</small></span><button type="button" id="signout-button" class="mini-button">Sign out</button>';
   const emailNode=document.getElementById('account-email');
   if(emailNode)emailNode.textContent=email;
   loadReleases();
   loadRoyalties();
   startArtistChat();
   const profileForm=document.getElementById('artist-profile-form');
   if(profileForm){
    const p=data.profile||{};
    profileForm.elements.artist_name.value=p.artist_name||'';
    profileForm.elements.biography.value=p.biography||'';
    profileForm.elements.country.value=p.country||'';
   }
   const signout=document.getElementById('signout-button');
   signout?.addEventListener('click',async()=>{
    signout.disabled=true;
    try{const result=await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin'});if(result.ok)location.reload();else{signout.disabled=false;alert('Could not sign out. Please try again.');}}catch(e){signout.disabled=false;alert('Could not sign out. Please check your connection.');}
   });
  }catch(error){
   authPanel.hidden=false;
   portalContent.hidden=true;
   if(loginMessage)loginMessage.textContent=error.message||'Could not load your account.';
  }
 }
 if(registerForm){
  registerForm.addEventListener('submit',async event=>{
   event.preventDefault();
   const form=new FormData(registerForm);
   const email=String(form.get('email')||'').trim().toLowerCase();
   const password=String(form.get('password')||'');
   const confirm=String(form.get('confirm_password')||'');
   if(password!==confirm){registerMessage.textContent='Your passwords do not match.';return;}
   registerButton.disabled=true;registerMessage.textContent='Creating your account…';
   try{
    const response=await fetch('/api/auth/register',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Registration could not be completed.');
    registerForm.reset();
    registerMessage.textContent=data.message||'Account created. Check your inbox for the verification email.';
   }catch(error){registerMessage.textContent=error.message||'Registration could not be completed.';}
   finally{registerButton.disabled=false;}
  });
 }

 const releaseForm=document.getElementById('release-form');
 const releaseList=document.getElementById('release-list');
 const releaseMessage=document.getElementById('release-message');
 const releaseButton=document.getElementById('release-submit');
 async function loadFiles(releaseId,target){
  try{
   const response=await fetch('/api/artist/release-files?release_id='+encodeURIComponent(releaseId),{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load uploaded files.');
   target.replaceChildren();
   if(!Array.isArray(data.files)||!data.files.length){target.textContent='No files uploaded yet.';return;}
   data.files.forEach(file=>{
    const line=document.createElement('p');line.className='form-note';
    const size=(Number(file.size_bytes||0)/1024/1024).toFixed(2);
    line.textContent=(file.file_type==='audio'?'WAV audio: ':'Cover artwork: ')+(file.filename||'Uploaded file')+' · '+size+' MB · Uploaded';
    target.append(line);
   });
  }catch(error){target.textContent=error.message||'Could not load uploaded files.';}
 }
 function renderReleases(releases){
  if(!releaseList)return;
  releaseList.replaceChildren();
  if(!releases.length){
   const empty=document.createElement('div');empty.className='empty-state';empty.textContent='You have not submitted any releases yet.';releaseList.append(empty);return;
  }
  releases.forEach(release=>{
   const item=document.createElement('article');item.className='release-item';
   const details=document.createElement('div');
   const title=document.createElement('strong');title.textContent=release.title||'Untitled release';
   const meta=document.createElement('p');meta.textContent=(release.release_type||'Release').toUpperCase()+' · '+(release.genre||'Genre not set')+' · '+(release.release_date||'Date not set');
   const state=document.createElement('small');const statusLabels={submitted:'Submitted for review',under_review:'Under review',approved:'Approved — awaiting distribution',rejected:'Not approved',delivered:'Sent to distributor',live:'Live on streaming platforms'};state.textContent='Status: '+(statusLabels[release.status]||String(release.status||'submitted').replace(/_/g,' '));
   details.append(title,meta,state);
   item.append(details);
   const uploadBox=document.createElement('div');uploadBox.className='release-upload';
   if(['submitted','under_review','approved'].includes(release.status)){
    const heading=document.createElement('strong');heading.textContent='Release files';
    const hint=document.createElement('p');hint.className='form-note';hint.textContent='Upload one WAV or MP3 audio file (maximum 50 MB) and one cover image (PNG, JPG or WebP).';
    const form=document.createElement('form');form.className='submission-form';
    const typeLabel=document.createElement('label');typeLabel.textContent='File type';
    const type=document.createElement('select');type.required=true;
    [['audio','WAV or MP3 audio'],['artwork','Cover artwork']].forEach(([value,labelText])=>{const option=document.createElement('option');option.value=value;option.textContent=labelText;type.append(option);});
    typeLabel.append(type);
    const fileLabel=document.createElement('label');fileLabel.textContent='Choose file';
    const file=document.createElement('input');file.type='file';file.required=true;file.accept='.wav,.mp3,audio/wav,audio/mpeg';
    type.addEventListener('change',()=>{file.value='';file.accept=type.value==='audio'?'.wav,.mp3,audio/wav,audio/mpeg':'.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp';});
    fileLabel.append(file);
    const button=document.createElement('button');button.type='submit';button.className='button button-outline';button.textContent='Upload file';
    const message=document.createElement('p');message.className='form-note';message.setAttribute('role','status');
    form.append(typeLabel,fileLabel,button,message);
    form.addEventListener('submit',async event=>{
     event.preventDefault();
     if(!file.files||!file.files[0]){message.textContent='Choose a file first.';return;}
     const payload=new FormData();payload.append('release_id',release.id);payload.append('file_type',type.value);payload.append('file',file.files[0]);
     button.disabled=true;message.textContent='Uploading securely…';
     try{
      const response=await fetch('/api/artist/release-files',{method:'POST',credentials:'same-origin',body:payload});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||'Upload failed.');
      message.textContent=data.message||'File uploaded.';
      file.value='';
      await loadFiles(release.id,filesList);
     }catch(error){message.textContent=error.message||'Upload failed.';}
     finally{button.disabled=false;}
    });
    const filesList=document.createElement('div');filesList.className='uploaded-files';filesList.textContent='Checking uploaded files…';
    uploadBox.append(heading,hint,form,filesList);
    loadFiles(release.id,filesList);
   }else{
    const note=document.createElement('p');note.className='form-note';note.textContent='File uploads are closed for this release at its current status.';uploadBox.append(note);
   }
   item.append(uploadBox);releaseList.append(item);
  });
 }
 async function loadReleases(){
  if(!releaseList)return;
  try{
   const response=await fetch('/api/artist/releases',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load releases.');
   renderReleases(Array.isArray(data.releases)?data.releases:[]);
  }catch(error){releaseList.textContent=error.message||'Could not load releases.';}
 }
  async function loadRoyalties(){
  const target=document.getElementById('artist-royalty-list');
  if(!target)return;
  target.textContent='Loading your royalty statements…';
  try{
   const response=await fetch('/api/artist/royalties',{credentials:'same-origin',cache:'no-store'});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Could not load royalty statements.');
   const entries=Array.isArray(data.entries)?data.entries:[];
   target.replaceChildren();
   if(!entries.length){const empty=document.createElement('p');empty.className='form-note';empty.textContent='No royalty statements have been recorded for your releases yet.';target.append(empty);return;}
   const money=value=>'£'+(Number(value||0)/100).toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2});
   const totals=entries.reduce((sum,e)=>{sum.net+=Number(e.net_amount||0);if(e.payment_status==='paid')sum.paid+=Number(e.net_amount||0);else sum.unpaid+=Number(e.net_amount||0);return sum;},{net:0,paid:0,unpaid:0});
   const summary=document.createElement('p');summary.className='form-note';summary.textContent='Total net earnings: '+money(totals.net)+' · Paid: '+money(totals.paid)+' · Unpaid: '+money(totals.unpaid);target.append(summary);
   entries.forEach(entry=>{
    const card=document.createElement('article');card.className='release-item';
    const details=document.createElement('div');
    const title=document.createElement('strong');title.textContent=entry.release_title||'Release';
    const period=document.createElement('p');period.className='form-note';period.textContent='Reporting period: '+(entry.period||'Not specified');
    const amounts=document.createElement('p');amounts.className='form-note';amounts.textContent='Gross '+money(entry.gross_amount)+' · Deductions '+money(entry.deductions)+' · Net '+money(entry.net_amount);
    const status=document.createElement('small');status.textContent='Payment status: '+(entry.payment_status==='paid'?'Paid':'Unpaid')+(entry.paid_at?' · '+new Date(entry.paid_at).toLocaleDateString('en-GB'):'');
    details.append(title,period,amounts,status);card.append(details);target.append(card);
   });
  }catch(error){target.textContent=error.message||'Could not load royalty statements.';}
 }
if(releaseForm){
  releaseForm.addEventListener('submit',async event=>{
   event.preventDefault();
   releaseButton.disabled=true;releaseMessage.textContent='Submitting release details…';
   const form=new FormData(releaseForm);
   try{
    const response=await fetch('/api/artist/releases',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({
     title:form.get('title'),release_type:form.get('release_type'),genre:form.get('genre'),
     release_date:form.get('release_date'),upc:form.get('upc'),
     copyright_year:Number(form.get('copyright_year')),copyright_owner:form.get('copyright_owner')
    })});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Could not submit release details.');
    releaseForm.reset();
    releaseMessage.textContent=data.message||'Release details submitted.';
    await loadReleases();
   }catch(error){releaseMessage.textContent=error.message||'Could not submit release details.';}
   finally{releaseButton.disabled=false;}
  });
 }

 const codeForm=document.getElementById('code-login-form');
 const codeEmail=document.getElementById('code-login-email');
 const codeValue=document.getElementById('code-login-value');
 const codeWrap=document.getElementById('code-entry-wrap');
 const codeMessage=document.getElementById('code-login-message');
 const codeRequestButton=document.getElementById('code-request-submit');
 const codeVerifyButton=document.getElementById('code-verify-submit');
 if(codeForm&&codeEmail&&codeValue&&codeWrap&&codeMessage&&codeRequestButton&&codeVerifyButton){
  codeForm.addEventListener('submit',async event=>{
   event.preventDefault();
   codeRequestButton.disabled=true;codeMessage.textContent='Sending sign-in code…';
   try{
    const response=await fetch('/api/auth/request-code',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:codeEmail.value.trim()})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Could not send a sign-in code.');
    codeWrap.hidden=false;codeMessage.textContent=data.message||'Check your inbox for a sign-in code.';
    codeValue.focus();
   }catch(error){codeMessage.textContent=error.message||'Could not send a sign-in code.';}
   finally{codeRequestButton.disabled=false;}
  });
  codeVerifyButton.addEventListener('click',async()=>{
   codeVerifyButton.disabled=true;codeMessage.textContent='Verifying code…';
   try{
    const response=await fetch('/api/auth/verify-code',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:codeEmail.value.trim(),code:codeValue.value.trim()})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Code verification failed.');
    codeMessage.textContent='Signed in. Loading your account…';
    await showAccount();
   }catch(error){codeMessage.textContent=error.message||'Code verification failed.';}
   finally{codeVerifyButton.disabled=false;}
  });
 }

 loginForm.addEventListener('submit',async event=>{
  event.preventDefault();
  loginMessage.textContent='Signing in…';
  loginButton.disabled=true;
  const form=new FormData(loginForm);
  try{
   const response=await fetch('/api/auth/login',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:form.get('email'),password:form.get('password')})});
   const data=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(data.error||'Sign-in failed. Please try again.');
   loginForm.reset();
   loginMessage.textContent='Signed in. Loading your account…';
   await showAccount();
  }catch(error){loginMessage.textContent=error.message||'Could not sign in.';}
  finally{loginButton.disabled=false;}
 });
 (async()=>{
  const statusNode=document.getElementById('registration-status');
  if(registerForm&&statusNode){
   try{
    const response=await fetch('/api/auth/registration-status',{credentials:'same-origin',cache:'no-store'});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error('Registration availability could not be checked.');
    if(data.registration_open){
     registerForm.hidden=false;
     statusNode.textContent='Create an artist account. You will need to verify your email address before signing in.';
    }else{
     registerForm.hidden=true;
     statusNode.textContent='Artist registration is currently closed while NXT Records completes testing. New accounts will require email verification before sign-in is available.';
    }
   }catch(error){
    registerForm.hidden=true;
    statusNode.textContent=error.message||'Registration is temporarily unavailable.';
   }
  }
 })();
 (async()=>{
  try{
   const response=await fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'});
   if(response.ok){const data=await response.json();if(data.authenticated){await showAccount();return;}}
  }catch(e){}
  authPanel.hidden=false;
  portalContent.hidden=true;
 })();
 const profileForm=document.getElementById('artist-profile-form');
 if(profileForm){
  profileForm.addEventListener('submit',async event=>{
   event.preventDefault();
   const button=document.getElementById('profile-save');
   const message=document.getElementById('profile-message');
   button.disabled=true; message.textContent='Saving profile…';
   const form=new FormData(profileForm);
   try{
    const response=await fetch('/api/artist/profile',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({artist_name:form.get('artist_name'),biography:form.get('biography'),country:form.get('country')})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Could not save profile.');
    message.textContent='Your artist profile has been saved.';
   }catch(error){message.textContent=error.message||'Could not save profile.';}
   finally{button.disabled=false;}
  });
 }

})();
