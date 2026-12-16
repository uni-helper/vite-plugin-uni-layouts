import process from 'node:process'

/**
 * Return whether the current build uses uni-app-x vapor mode.
 * The compiler sets `UNI_APP_X_DOM2=true` in vapor mode.
 */
export function isUniAppXVapor(): boolean {
  return process.env.UNI_APP_X_DOM2 === 'true'
}

/**
 * Return whether the current build targets uni-app-x.
 * The compiler sets `UNI_APP_X=true`. A vapor build sets it too.
 */
export function isUniAppX(): boolean {
  return process.env.UNI_APP_X === 'true' || isUniAppXVapor()
}
