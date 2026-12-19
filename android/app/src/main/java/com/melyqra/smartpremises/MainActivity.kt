package com.melyqra.smartpremises
import android.Manifest
import android.content.Intent
import android.app.NotificationChannel
import android.app.NotificationManager
import android.os.Build
import android.os.Bundle
import androidx.lifecycle.lifecycleScope
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Security
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight

import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.melyqra.smartpremises.data.Incident
import com.melyqra.smartpremises.data.SupabaseAuthManager
import kotlinx.coroutines.launch
import org.json.JSONObject
import com.melyqra.smartpremises.ui.AppState
import com.melyqra.smartpremises.ui.AppViewModel

private val Ink=Color(0xFF10221D)
private val Forest=Color(0xFF176B4A)
private val Canvas=Color(0xFFF5F8F6)
private val Muted=Color(0xFF718078)

class MainActivity:ComponentActivity() {
 private val viewModel:AppViewModel by viewModels()
 private val authManager by lazy { SupabaseAuthManager(applicationContext) }
 private val preferences by lazy { getSharedPreferences("guard_settings", MODE_PRIVATE) }
 private val notificationPermission=registerForActivityResult(ActivityResultContracts.RequestPermission()) { }
 private var permissionRequested=false

 override fun onCreate(savedInstanceState:Bundle?) { super.onCreate(savedInstanceState)
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
   getSystemService(NotificationManager::class.java).createNotificationChannel(
    NotificationChannel("smartpremises_incidents", "Security incidents", NotificationManager.IMPORTANCE_HIGH)
   )
  }
  handleAuthIntent(intent)
  setContent {
   MaterialTheme(colorScheme=lightColorScheme(primary=Forest,background=Canvas,surface=Color.White,onSurface=Ink)) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LaunchedEffect(state.connected) { if(state.connected && Build.VERSION.SDK_INT>=33 && !permissionRequested) { permissionRequested=true;notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS) } }
    Surface(Modifier.fillMaxSize(),color=Canvas) {
     when {
      state.connected -> IncidentHome(state,viewModel::refresh,viewModel::signOut,viewModel::updateIncident,viewModel::selectPushSite,viewModel::selectPushContact,viewModel::registerMobilePushTarget)
      state.needsOnboarding -> AccountSetupScreen(state.loading,state.error,{ details ->
       lifecycleScope.launch {
        runCatching {
         val session=authManager.validSession() ?: throw IllegalStateException("Your Google session expired. Sign in again.")
         authManager.createInitialAccount(session,JSONObject(details))
         if(session.baseUrl.isNotBlank()) viewModel.connect(session.baseUrl)
         else viewModel.accountSetupComplete()
        }.onFailure { viewModel.setAuthError(it.message ?: "Unable to create your organisation.") }
       }
      },viewModel::signOut)
      state.accountSetupComplete -> AccountSetupComplete(
       state.baseUrl,state.error,
       onConnect={ url -> preferences.edit().putString("api_base_url",url.trim()).apply(); viewModel.connect(url) },
       onSignOut=viewModel::signOut
      )
      else -> LoginScreen(
       BuildConfig.API_BASE_URL,state.loading,state.error,
       onGoogleSignIn={ url ->
        preferences.edit().putString("api_base_url",url.trim()).apply()
        runCatching { startActivity(authManager.googleSignInIntent()) }
         .onFailure { viewModel.setAuthError(it.message ?: "Unable to open Google sign-in.") }
       }
      )
     }
    }
   }
  }
 }

 private fun handleAuthIntent(intent:Intent?) {
  val callback=intent?.data ?: return
  lifecycleScope.launch {
   runCatching {
    val apiUrl=preferences.getString("api_base_url",BuildConfig.API_BASE_URL).orEmpty()
    val session=authManager.exchangeRedirect(callback,apiUrl)
    if(apiUrl.isBlank()) viewModel.beginOnboarding(apiUrl,session.accessToken)
    else viewModel.connect(apiUrl)
   }.onFailure { viewModel.setAuthError(it.message ?: "Google sign-in failed.") }
  }
 }

 override fun onNewIntent(intent:Intent) {
  super.onNewIntent(intent)
  setIntent(intent)
  if(intent.data!=null) handleAuthIntent(intent) else viewModel.refresh()
 }
}

@Composable private fun LoginScreen(initialUrl:String,loading:Boolean,error:String?,onGoogleSignIn:(String)->Unit) {
 var url by remember(initialUrl) { mutableStateOf(initialUrl) }
 var showServerSettings by remember { mutableStateOf(initialUrl.isBlank()) }
 Column(Modifier.fillMaxSize().background(Canvas).padding(horizontal=24.dp,vertical=28.dp),verticalArrangement=Arrangement.Center) {
  Row(verticalAlignment=Alignment.CenterVertically) {
   Box(Modifier.size(48.dp).background(Forest.copy(alpha=0.10f),RoundedCornerShape(15.dp)),contentAlignment=Alignment.Center) {
    Icon(Icons.Default.Shield,null,tint=Forest,modifier=Modifier.size(28.dp))
   }
   Spacer(Modifier.width(12.dp))
   Column { Text("MELYQRA GUARD",style=MaterialTheme.typography.titleMedium,color=Ink,fontWeight=FontWeight.Bold);Text("SECURITY OPERATIONS",style=MaterialTheme.typography.labelSmall,color=Muted) }
  }
  Spacer(Modifier.height(34.dp))
  Text("Welcome to Guard",style=MaterialTheme.typography.headlineLarge,fontWeight=FontWeight.Bold,color=Ink)
  Spacer(Modifier.height(8.dp))
  Text("Create your account or sign in with Google. You will set up your organisation after signing in.",color=Muted,style=MaterialTheme.typography.bodyLarge)
  Spacer(Modifier.height(26.dp))
  Column(Modifier.fillMaxWidth().background(Color.White,RoundedCornerShape(22.dp)).padding(20.dp)) {
   Text("Continue securely",style=MaterialTheme.typography.titleMedium,fontWeight=FontWeight.SemiBold,color=Ink)
   Spacer(Modifier.height(14.dp))
   Button(onClick={onGoogleSignIn(url)},enabled=!loading,modifier=Modifier.fillMaxWidth().height(54.dp),shape=RoundedCornerShape(14.dp)) {
    if(loading) CircularProgressIndicator(Modifier.size(18.dp),color=Color.White,strokeWidth=2.dp) else Text("Continue with Google",fontWeight=FontWeight.SemiBold)
   }
   TextButton(onClick={showServerSettings=!showServerSettings},modifier=Modifier.align(Alignment.CenterHorizontally)) { Text(if(showServerSettings) "Hide server settings" else "Server settings") }
   if(showServerSettings) {
    OutlinedTextField(value=url,onValueChange={url=it},label={Text("Guard API address")},placeholder={Text("https://your-guard-api")},singleLine=true,modifier=Modifier.fillMaxWidth())
    Text("The API address is supplied by your deployment administrator. Leave blank only to create your account before the API is connected.",color=Muted,style=MaterialTheme.typography.labelSmall)
   }
  }
  if(error!=null) { Spacer(Modifier.height(12.dp));Text(error,color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall) }
  Spacer(Modifier.height(16.dp))
  Text("Your session is stored using Android Keystore encryption.",color=Muted,style=MaterialTheme.typography.labelSmall)
 }
}

@Composable private fun AccountSetupScreen(loading:Boolean,error:String?,onSubmit:(Map<String,String>)->Unit,onSignOut:()->Unit) {
 var businessName by remember { mutableStateOf("") }
 var businessType by remember { mutableStateOf("Commercial premises") }
 var country by remember { mutableStateOf("Kenya") }
 var contactName by remember { mutableStateOf("") }
 var contactEmail by remember { mutableStateOf("") }
 var contactPhone by remember { mutableStateOf("") }
 var siteName by remember { mutableStateOf("Main premises") }
 var siteAddress by remember { mutableStateOf("") }
 var operationalDetails by remember { mutableStateOf("") }
 var timezone by remember { mutableStateOf("Africa/Nairobi") }
 Column(Modifier.fillMaxSize().background(Canvas).padding(20.dp)) {
  Text("ACCOUNT SETUP / 01",color=Forest,style=MaterialTheme.typography.labelLarge,fontWeight=FontWeight.Bold)
  Spacer(Modifier.height(8.dp))
  Text("Set up your organisation",color=Ink,style=MaterialTheme.typography.headlineMedium,fontWeight=FontWeight.Bold)
  Text("Add your business and first premises to finish creating your Guard account.",color=Muted,style=MaterialTheme.typography.bodyMedium)
  Spacer(Modifier.height(14.dp))
  LazyColumn(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(10.dp)) {
   item { OutlinedTextField(businessName,{businessName=it},label={Text("Organisation name")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(businessType,{businessType=it},label={Text("Business type")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(country,{country=it},label={Text("Country")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(contactName,{contactName=it},label={Text("Contact person")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(contactEmail,{contactEmail=it},label={Text("Contact email")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(contactPhone,{contactPhone=it},label={Text("Contact phone")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(siteName,{siteName=it},label={Text("First premises name")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(siteAddress,{siteAddress=it},label={Text("Premises address")},placeholder={Text("Street, town/city, county")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(operationalDetails,{operationalDetails=it},label={Text("Operational details (optional)")},minLines=3,modifier=Modifier.fillMaxWidth()) }
   item { OutlinedTextField(timezone,{timezone=it},label={Text("Timezone")},singleLine=true,modifier=Modifier.fillMaxWidth()) }
  }
  if(error!=null) Text(error,color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall)
  Button(onClick={onSubmit(mapOf("business_name" to businessName,"business_type" to businessType,"country" to country,"contact_name" to contactName,"contact_email" to contactEmail,"contact_phone" to contactPhone,"site_name" to siteName,"site_address" to siteAddress,"operational_details" to operationalDetails,"timezone" to timezone))},enabled=!loading && businessName.trim().length>=2 && siteName.trim().length>=2 && siteAddress.trim().length>=3,modifier=Modifier.fillMaxWidth().height(52.dp)) {
   if(loading) CircularProgressIndicator(Modifier.size(18.dp),color=Color.White,strokeWidth=2.dp) else Text("Create organisation & continue")
  }
  TextButton(onClick=onSignOut,modifier=Modifier.align(Alignment.CenterHorizontally)) { Text("Sign out") }
 }
}

@Composable private fun AccountSetupComplete(initialUrl:String,error:String?,onConnect:(String)->Unit,onSignOut:()->Unit) {
 var url by remember(initialUrl) { mutableStateOf(initialUrl) }
 Column(Modifier.fillMaxSize().background(Canvas).padding(28.dp),verticalArrangement=Arrangement.Center,horizontalAlignment=Alignment.CenterHorizontally) {
  Icon(Icons.Default.Shield,null,tint=Forest,modifier=Modifier.size(56.dp))
  Spacer(Modifier.height(18.dp))
  Text("Your organisation is set up",color=Ink,style=MaterialTheme.typography.headlineSmall,fontWeight=FontWeight.Bold)
  Spacer(Modifier.height(8.dp))
  Text("Your Google account and organisation are ready. Enter the deployed Guard API address to load cameras and incidents.",color=Muted)
  Spacer(Modifier.height(18.dp))
  OutlinedTextField(value=url,onValueChange={url=it},label={Text("Guard API address")},placeholder={Text("https://your-guard-api")},singleLine=true,modifier=Modifier.fillMaxWidth())
  if(error!=null) { Spacer(Modifier.height(8.dp));Text(error,color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall) }
  Spacer(Modifier.height(12.dp))
  Button(onClick={onConnect(url)},enabled=url.trim().startsWith("https://") || url.trim().startsWith("http://10.0.2.2"),modifier=Modifier.fillMaxWidth()) { Text("Connect to Guard") }
  TextButton(onClick=onSignOut,modifier=Modifier.align(Alignment.CenterHorizontally)) { Text("Sign out") }
 }
}

@Composable private fun IncidentHome(
 state:AppState,
 onRefresh:()->Unit,
 onSignOut:()->Unit,
 onUpdate:(Incident,String)->Unit,
 onSelectPushSite:(String)->Unit,
 onSelectPushContact:(String)->Unit,
 onRegisterPush:()->Unit
) {
 var showPushSettings by remember { mutableStateOf(false) }
 var siteMenuExpanded by remember { mutableStateOf(false) }
 var contactMenuExpanded by remember { mutableStateOf(false) }
 Column(Modifier.fillMaxSize().background(Canvas)) {
  Column(Modifier.fillMaxWidth().background(Ink).padding(horizontal=22.dp,vertical=22.dp)) {
   Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.SpaceBetween,modifier=Modifier.fillMaxWidth()) {
    Column { Text("SMARTPREMISES",color=Color(0xFF9BD5B6),style=MaterialTheme.typography.labelLarge,fontWeight=FontWeight.Bold);Text("Security overview",color=Color.White,style=MaterialTheme.typography.headlineSmall,fontWeight=FontWeight.Bold) }
    IconButton(onClick=onRefresh) { Icon(Icons.Default.Refresh,"Refresh",tint=Color.White) }
   }
   Spacer(Modifier.height(18.dp))
   Row(horizontalArrangement=Arrangement.spacedBy(10.dp)) {
    MetricCard("OPEN INCIDENTS",state.incidents.size.toString(),Modifier.weight(1f))
    MetricCard("CRITICAL",state.incidents.count { it.severity.equals("critical",true) }.toString(),Modifier.weight(1f))
   }
  }
  Row(Modifier.fillMaxWidth().padding(horizontal=20.dp,vertical=16.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.SpaceBetween) {
   Column { Text("Incident feed",style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.Bold,color=Ink);Text("Auto-refreshes every 15 seconds while connected",color=Muted,style=MaterialTheme.typography.bodySmall) }
   TextButton(onClick=onSignOut) { Text("Sign out") }
  }
  if(state.error!=null) Text(state.error,color=MaterialTheme.colorScheme.error,modifier=Modifier.padding(horizontal=20.dp))
  Row(Modifier.fillMaxWidth().padding(horizontal=20.dp, vertical=4.dp), verticalAlignment=Alignment.CenterVertically, horizontalArrangement=Arrangement.SpaceBetween) {
   Column(Modifier.weight(1f)) {
    Text("Native Android push", style=MaterialTheme.typography.titleSmall, fontWeight=FontWeight.SemiBold, color=Ink)
    state.pushStatus?.let { Text(it, color=Muted, style=MaterialTheme.typography.bodySmall) }
   }
   TextButton(onClick={showPushSettings=true}) { Text("Configure") }
  }
  if (showPushSettings) {
   AlertDialog(
    onDismissRequest={showPushSettings=false},
    title={Text("Native Android push")},
    text={
     Column(verticalArrangement=Arrangement.spacedBy(8.dp)) {
      Text("Choose the site and an escalation contact that has push notifications enabled.", color=Muted)
      Box {
       OutlinedButton(onClick={siteMenuExpanded=true}, modifier=Modifier.fillMaxWidth()) {
        Text(state.sites.firstOrNull { it.id == state.pushSiteId }?.name ?: "Select site")
       }
       DropdownMenu(expanded=siteMenuExpanded,onDismissRequest={siteMenuExpanded=false}) {
        state.sites.forEach { site ->
         DropdownMenuItem(text={Text(site.name)},onClick={onSelectPushSite(site.id);siteMenuExpanded=false})
        }
       }
      }
      Box {
       OutlinedButton(onClick={contactMenuExpanded=true},enabled=state.pushContacts.any { it.enabled && it.notifyPush },modifier=Modifier.fillMaxWidth()) {
        Text(state.pushContacts.firstOrNull { it.id == state.pushContactId }?.let { "${it.displayName} · ${it.roleName}" } ?: "Select alert recipient")
       }
       DropdownMenu(expanded=contactMenuExpanded,onDismissRequest={contactMenuExpanded=false}) {
        state.pushContacts.filter { it.enabled && it.notifyPush }.forEach { contact ->
         DropdownMenuItem(text={Text("${contact.displayName} · ${contact.roleName}")},onClick={onSelectPushContact(contact.id);contactMenuExpanded=false})
        }
       }
      }
      if (state.sites.isEmpty()) Text("Create a site in the Guard dashboard before registering a device.",color=Muted,style=MaterialTheme.typography.bodySmall)
      else if (state.pushContacts.none { it.enabled && it.notifyPush }) Text("No push-enabled escalation contacts exist for this site. Add one in the Guard dashboard.",color=Muted,style=MaterialTheme.typography.bodySmall)
      state.pushStatus?.let { Text(it, color=Muted, style=MaterialTheme.typography.bodySmall) }
     }
    },
    confirmButton={TextButton(onClick={onRegisterPush();showPushSettings=false},enabled=state.pushSiteId.isNotBlank() && state.pushContactId.isNotBlank()) { Text("Enable push") }},
    dismissButton={TextButton(onClick={showPushSettings=false}) { Text("Cancel") }}
   )
  }
  if(state.incidents.isEmpty()) {
   Column(Modifier.fillMaxWidth().weight(1f),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.Center) {
    Icon(Icons.Default.Shield,null,tint=Forest,modifier=Modifier.size(54.dp));Spacer(Modifier.height(12.dp))
    Text("No open incidents",style=MaterialTheme.typography.titleMedium,fontWeight=FontWeight.SemiBold);Text("New detections will appear here.",color=Muted)
   }
  } else {
   LazyColumn(Modifier.weight(1f),contentPadding=PaddingValues(start=16.dp,end=16.dp,bottom=24.dp),verticalArrangement=Arrangement.spacedBy(12.dp)) {
    items(state.incidents,key={it.id}) { incident->IncidentCard(incident,onUpdate) }
   }
  }
 }
}

@Composable private fun MetricCard(label:String,value:String,modifier:Modifier=Modifier) {
 Column(modifier.background(Color(0xFF1B342B),RoundedCornerShape(16.dp)).padding(16.dp)) {
  Text(label,color=Color(0xFFB5C9BE),style=MaterialTheme.typography.labelSmall);Text(value,color=Color.White,style=MaterialTheme.typography.headlineMedium,fontWeight=FontWeight.Bold)
 }
}

@Composable private fun IncidentCard(incident:Incident,onUpdate:(Incident,String)->Unit) {
 val critical=incident.severity.equals("critical",true)
 Column(Modifier.fillMaxWidth().background(Color.White,RoundedCornerShape(18.dp)).padding(16.dp)) {
  Row(verticalAlignment=Alignment.CenterVertically) {
   Icon(Icons.Default.Warning,null,tint=if(critical) Color(0xFFC0392B) else Color(0xFFB7791F));Spacer(Modifier.width(8.dp))
   Text(incident.severity.uppercase(),color=if(critical) Color(0xFFC0392B) else Color(0xFF9A6700),fontWeight=FontWeight.Bold,style=MaterialTheme.typography.labelMedium)
   Spacer(Modifier.weight(1f));Text(incident.eventType.replace('_',' '),color=Muted,style=MaterialTheme.typography.labelSmall)
  }
  Spacer(Modifier.height(10.dp));Text(incident.description,color=Ink,fontWeight=FontWeight.SemiBold,style=MaterialTheme.typography.titleMedium)
  Spacer(Modifier.height(6.dp));Text("Confidence "+(incident.confidence*100).toInt()+"%  ·  "+incident.detectedAt,color=Muted,style=MaterialTheme.typography.bodySmall)
  Spacer(Modifier.height(14.dp))
  Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
   OutlinedButton(onClick={onUpdate(incident,"acknowledged")},modifier=Modifier.weight(1f)) { Text("Acknowledge") }
   Button(onClick={onUpdate(incident,"resolved")},modifier=Modifier.weight(1f)) { Text("Resolve") }
  }
 }
}
