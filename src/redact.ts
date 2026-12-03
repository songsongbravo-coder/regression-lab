// Removes credentials from text that is logged, stored in reports or sent to a model.
export function redact(value:string){
 value=value.replace(/([?&](?:refreshToken|accessToken|token|password|secret|code|ticket)=)[^\s"'&]+/gi,'$1[REDACTED]');
 for(const [k,v]of Object.entries(process.env)){if(v&&v.length>=4&&/(PASSWORD|SECRET|TOKEN|API_KEY|LOGIN_CODE)/i.test(k))value=value.split(v).join('[REDACTED]');}
 return value;
}
