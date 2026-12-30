(function(){
 const authPanel=document.getElementById('auth-panel');
 const portalContent=document.getElementById('portal-content');
 const loginForm=document.getElementById('login-form');
 const loginMessage=document.getElementById('login-message');
 const loginButton=document.getElementById('login-submit');
 if(!authPanel||!portalContent||!loginForm)return;
 const showAccount=account=>{
  authPanel.hidden=true;
  portalContent.hidden=false;
  const chip=document.querySelector('.user-chip');
  if(chip){
   const label=(account.email||'Artist account').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
   chip.innerHTML='<span class="avatar">N</span><span><b>'+label+'</b><small>Verified artist account</small></span><button type="button" id="signout-button" class="mini-button">Sign out</button>';
   document.getElementById('signout-button').addEventListener('click',async()=>{
    const response=await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin'});
    if(response.ok) location.reload();
   });
  }
 };
 const checkSession=async()=>{
  try{
   const response=await fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'});
   if(response.ok){const data=await response.json();if(data.authenticated&&data.account){showAccount(data.account);return;}}
  }catch(e){}
  authPanel.hidden=false;
  portalContent.hidden=true;
 };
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
   loginMessage.textContent='Signed in successfully.';
   showAccount(data.account||{email:form.get('email')});
  }catch(error){loginMessage.textContent=error.message||'Could not sign in.';}
  finally{loginButton.disabled=false;}
 });
 checkSession();
})();
(function(){
 const KEY='nxtrecords-demo-releases-v1';
 const seed=[
  {id:'NXT-DEMO-001',title:'Midnight Drive',artist:'Alex Morgan',type:'Single',genre:'R&B / Soul',date:'2027-02-12',status:'In review',credits:'Alex Morgan — songwriter; Jamie Reed — producer',isrc:'',notes:'Lead single from upcoming project.',created:'Demo record'},
  {id:'NXT-DEMO-002',title:'New Beginnings',artist:'Alex Morgan',type:'Single',genre:'Rap / Hip-hop',date:'2027-01-20',status:'Approved',credits:'Alex Morgan — songwriter and performer',isrc:'',notes:'Approved in demo only. Not delivered to stores.',created:'Demo record'}
 ];
 const read=()=>{try{return JSON.parse(localStorage.getItem(KEY))||seed}catch(e){return seed}};
 const save=x=>localStorage.setItem(KEY,JSON.stringify(x));
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const badge=s=>`<span class="pill ${s==='In review'?'review':s==='Rejected'?'rejected':''}">${esc(s)}</span>`;
 function renderArtist(){const list=document.getElementById('release-list');if(!list)return;const items=read();list.innerHTML=items.map(x=>`<article class="release-card"><div class="release-main"><div class="cover-placeholder">NXT</div><div><h3>${esc(x.title)}</h3><p>${esc(x.type)} · ${esc(x.artist)} · Requested ${esc(x.date||'Not set')}</p><p class="detail-meta">Reference: ${esc(x.id)} · ${esc(x.genre||'Genre not set')}</p></div></div><div>${badge(x.status)}</div></article>`).join('')||'<div class="empty-state">No releases submitted yet.</div>';const pending=items.filter(x=>x.status==='In review').length;document.getElementById('stat-total').textContent=String(items.length).padStart(2,'0');document.getElementById('stat-review').textContent=String(pending).padStart(2,'0');document.getElementById('stat-approved').textContent=String(items.filter(x=>x.status==='Approved').length).padStart(2,'0');}
 function renderAdmin(){const list=document.getElementById('admin-list');if(!list)return;const items=read();list.innerHTML=items.map(x=>`<article class="release-card"><div class="release-main"><div class="cover-placeholder">NXT</div><div><h3>${esc(x.title)} — ${esc(x.artist)}</h3><p>${esc(x.type)} · ${esc(x.genre)} · Requested ${esc(x.date||'Not set')}</p><p class="detail-meta">Ref: ${esc(x.id)} · Credits: ${esc(x.credits||'Not supplied')}<br>ISRC: ${esc(x.isrc||'Not assigned')}<br>Notes: ${esc(x.notes||'None')}</p></div></div><div><div>${badge(x.status)}</div><div class="release-actions">${x.status==='In review'?`<button class="mini-button approve" data-action="approve" data-id="${esc(x.id)}">Approve</button><button class="mini-button reject" data-action="reject" data-id="${esc(x.id)}">Request changes</button>`:''}</div></div></article>`).join('')||'<div class="empty-state">No submissions yet.</div>';document.getElementById('admin-total').textContent=String(items.length).padStart(2,'0');document.getElementById('admin-pending').textContent=String(items.filter(x=>x.status==='In review').length).padStart(2,'0');document.getElementById('admin-approved').textContent=String(items.filter(x=>x.status==='Approved').length).padStart(2,'0');}
 const form=document.getElementById('release-form');if(form){renderArtist();const panel=document.getElementById('release-form-panel');panel.style.display='none';document.getElementById('new-release-btn').addEventListener('click',()=>{panel.style.display='block';panel.scrollIntoView({behavior:'smooth'});});document.getElementById('cancel-form').addEventListener('click',()=>{panel.style.display='none';form.reset();});form.addEventListener('submit',e=>{e.preventDefault();const f=new FormData(form);const items=read();const audio=form.elements.audio.files[0],art=form.elements.artwork.files[0];const item={id:'NXT-'+Date.now().toString().slice(-8),title:f.get('title'),artist:f.get('artist'),type:f.get('type'),genre:f.get('genre'),date:f.get('date'),credits:f.get('credits'),isrc:f.get('isrc'),notes:f.get('notes'),status:'In review',audioName:audio?.name,artworkName:art?.name,created:new Date().toISOString()};items.unshift(item);save(items);form.reset();panel.style.display='none';renderArtist();alert('Demo submission saved in this browser. No files were uploaded and nothing was sent to ABACUOS.');window.scrollTo({top:document.querySelector('.portal-section').offsetTop-80,behavior:'smooth'});});}
 if(document.getElementById('admin-list')){renderAdmin();document.getElementById('admin-list').addEventListener('click',e=>{const b=e.target.closest('button[data-action]');if(!b)return;const items=read(),item=items.find(x=>x.id===b.dataset.id);if(!item)return;item.status=b.dataset.action==='approve'?'Approved':'Rejected';save(items);renderAdmin();});document.getElementById('reset-demo').addEventListener('click',()=>{if(confirm('Reset all demo submissions to the original examples?')){save(seed);renderAdmin();}});}
})();
