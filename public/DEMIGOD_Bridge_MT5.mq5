#property strict
input string ApiBase="https://demigod-ai-8pibi6.v2.appdeploy.ai";
input string BridgeToken="";
int OnInit(){Print("DEMIGOD MT5 Bridge initialized. Configure authenticated transport before live execution.");return(INIT_SUCCEEDED);}
void OnTick(){}