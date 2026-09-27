//+------------------------------------------------------------------+
//| DEMIGOD Bridge — MT4 reference Expert Advisor                    |
//| Produced & Licensed by CodePhantom Technologies                  |
//|                                                                  |
//| STATUS: HEARTBEAT ONLY. This EA reports terminal connectivity to |
//| the DEMIGOD backend. It does NOT place, modify or close trades.  |
//| It has not been compiled or tested in CI (no MetaEditor there);  |
//| compile and test on a DEMO account first.                        |
//|                                                                  |
//| Setup:                                                           |
//|  1. DEMIGOD app -> MetaTrader -> Create bridge token.            |
//|  2. Tools > Options > Expert Advisors > Allow WebRequest for     |
//|     your DEMIGOD API URL (exactly as entered in ApiBase).        |
//|  3. Attach to any chart and set ApiBase + BridgeToken.           |
//| Never enter your broker password anywhere in DEMIGOD.            |
//+------------------------------------------------------------------+
#property strict
#property copyright "CodePhantom Technologies"
#property version   "0.20"
#property description "DEMIGOD Bridge (heartbeat only, no trading)"

input string ApiBase          = "https://your-demigod-domain.example";
input string BridgeToken      = "";
input int    HeartbeatSeconds = 60;

const string EA_VERSION = "0.2.0";

int OnInit()
  {
   if(StringLen(BridgeToken) == 0 || StringFind(ApiBase, "https://") != 0)
     {
      Print("DEMIGOD Bridge: set BridgeToken and an https:// ApiBase.");
      return(INIT_PARAMETERS_INCORRECT);
     }
   EventSetTimer(MathMax(HeartbeatSeconds, 30));
   SendHeartbeat();
   return(INIT_SUCCEEDED);
  }

void OnDeinit(const int reason) { EventKillTimer(); }
void OnTimer()                  { SendHeartbeat(); }
void OnTick()                   { /* intentionally empty: no trading logic */ }

string AccountMode()
  {
   long m = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(m == ACCOUNT_TRADE_MODE_DEMO)    return("DEMO");
   if(m == ACCOUNT_TRADE_MODE_REAL)    return("REAL");
   if(m == ACCOUNT_TRADE_MODE_CONTEST) return("CONTEST");
   return("UNKNOWN");
  }

void SendHeartbeat()
  {
   string body = StringFormat("{\"platform\":\"MT4\",\"terminalBuild\":%d,\"accountServer\":\"%s\",\"accountMode\":\"%s\",\"eaVersion\":\"%s\"}",
                              (int)TerminalInfoInteger(TERMINAL_BUILD), AccountInfoString(ACCOUNT_SERVER), AccountMode(), EA_VERSION);
   char data[];
   StringToCharArray(body, data, 0, StringLen(body), CP_UTF8);
   char result[];
   string resultHeaders;
   string headers = "Content-Type: application/json\r\nAuthorization: Bearer " + BridgeToken + "\r\n";
   ResetLastError();
   int status = WebRequest("POST", ApiBase + "/api/bridge/heartbeat", headers, 5000, data, result, resultHeaders);
   if(status == -1)
      PrintFormat("DEMIGOD heartbeat failed (error %d). Allow WebRequest for %s.", GetLastError(), ApiBase);
   else if(status != 200)
      PrintFormat("DEMIGOD heartbeat rejected: HTTP %d %s", status, CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8));
   // The response always contains "commands":[] while live execution is disabled server-side.
  }
