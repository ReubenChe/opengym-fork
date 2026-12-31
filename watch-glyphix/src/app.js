import app from '@system.app'

export default {
  onCreate () {
    try {
      app.keepForeground({ enable: true })
    } catch (e) {
      // Some OEM firmware removes this API. The app still works while it is visible.
    }
  },
  onShow () {},
  onHide () {},
  onDestroy () {},
}
