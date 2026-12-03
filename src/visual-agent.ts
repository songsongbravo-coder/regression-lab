import fs from 'node:fs/promises';
import path from 'node:path';
import type {Page} from '@playwright/test';
import {PlaywrightAgent} from '@midscene/web/playwright';
export function createVisualAgent(page:Page){
 // Midscene names are one path segment; the platform owns the output directory.
 return new PlaywrightAgent(page,{generateReport:false,persistExecutionDump:false,autoPrintReportMsg:false,reportFileName:'regression-visual'});
}
export async function saveVisualReport(agent:PlaywrightAgent,directory:string){
 const html=agent.reportHTMLString({inlineScreenshots:true});if(html)await fs.writeFile(path.join(directory,'midscene.html'),html);
}
