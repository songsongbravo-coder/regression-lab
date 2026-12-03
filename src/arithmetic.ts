// Arithmetic captchas ("6 - 2 = ?"): the answer is computed by the platform, never taken from a model or OCR guess.
export type Arithmetic={a:number;op:'+'|'-'|'×'|'÷';b:number;answer:number};
export type OperandDigits=1|2;

/**
 * Parses "<number> <operator> <number>" from a recognized question. Each number has exactly `digits` digits;
 * whatever follows the second number is the "= ?" tail and is ignored, because OCR often reads that tail as
 * another digit (2-8=? as "2-89"). A leading number of the wrong length is never trimmed to fit.
 */
export function parseArithmetic(text:string,digits:OperandDigits=1):Arithmetic|undefined{
 const normalized=text.normalize('NFKC').replace(/\s+/g,'').replace(/[xX*]/g,'×').replace(/[/:]/g,'÷').replace(/[一—–−_]/g,'-').replace(/十/g,'+');
 const m=new RegExp('^(\\d{'+digits+'})([+\\-×÷])(\\d{'+digits+'})(?!\\d*[+×÷])').exec(normalized);
 if(!m)return;
 const a=Number(m[1]),b=Number(m[3]),op=m[2] as Arithmetic['op'];
 const answer=op==='+'?a+b:op==='-'?a-b:op==='×'?a*b:b!==0&&a%b===0?a/b:NaN;
 return Number.isInteger(answer)?{a,op,b,answer}:undefined;
}
