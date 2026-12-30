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
