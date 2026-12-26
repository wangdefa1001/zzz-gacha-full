// 本插件命令的唯二合法前缀（用户确认）：% / #zzz / #ZZZ / #绝区零。
// 不再接受 /、％、裸 #、无前缀等写法，避免抢走其它插件的同名指令。
export const COMMAND_PREFIX_SOURCE = '(?:%|#zzz|#ZZZ|#绝区零)'
export function commandRegExp(body) { return new RegExp('^' + COMMAND_PREFIX_SOURCE + body + '$') }
export function hasAllowedCommandPrefix(msg) { return new RegExp('^' + COMMAND_PREFIX_SOURCE).test(String(msg ?? '').trim()) }
