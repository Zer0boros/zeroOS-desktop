/** Exact product control dispatch exceptions, shared with Supervisor admission. */
export function isProductControlRoute(method:string|undefined,url:URL){return method==='POST'&&!url.search&&['/coding/product/stop','/coding/product/recovery/check','/coding/product/recovery/confirm'].includes(url.pathname);}
