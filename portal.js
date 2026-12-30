(function(){
 const authPanel=document.getElementById('auth-panel');
 const portalContent=document.getElementById('portal-content');
 const loginForm=document.getElementById('login-form');
 const loginMessage=document.getElementById('login-message');
 const loginButton=document.getElementById('login-submit');
 if(!authPanel||!portalContent||!loginForm)return;
 const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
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
   const profileNode=document.getElementById('artist-profile-status');
   if(profileNode){
    const p=data.profile;
    profileNode.textContent=p?.artist_name?'Artist name: '+p.artist_name:'No artist profile has been created yet.';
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
  try{
   const response=await fetch('/api/auth/me',{credentials:'same-origin',cache:'no-store'});
   if(response.ok){const data=await response.json();if(data.authenticated){await showAccount();return;}}
  }catch(e){}
  authPanel.hidden=false;
  portalContent.hidden=true;
 })();
})();
