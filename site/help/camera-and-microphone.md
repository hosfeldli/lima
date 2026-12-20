---
title: Camera and microphone
summary: Get a site's camera, microphone or screen sharing working, and fix it when macOS says no.
---
Two things have to agree before a site can use your camera or microphone: **Lima** (does this site have your permission?) and **macOS** (may Lima use the device at all?). Most problems are one of the two.

## The usual way
1. Join the call. The site asks to use your camera or microphone.
2. Lima shows its prompt under the address field. Pick the device and choose **Allow**.
3. The first time, macOS asks too: "Lima would like to access the camera". Choose **Allow**.

While a site uses a device, an indicator shows in the address field. Click it to see or change what the site may use. When you switch away from a call, a small pill at the bottom of the sidebar shows it, with buttons to mute your microphone or camera and to jump back. Lima never unloads, clears or tidies away a tab that's in a call.

## If the site still can't hear or see you
### 1. Check the site's permission
Click the icon at the left of the address field (the padlock or the permissions icon) and look at **Camera**, **Microphone** and **Screen**. If one says Blocked, clear it and reload the page.

### 2. Check macOS
Open System Settings → **Privacy & Security** and check that **Lima** is turned on in:
- **Camera**
- **Microphone**
- **Screen & System Audio Recording** (screen sharing; and **System Audio Recording Only** if you let the music notes follow the beat)

If you change Screen Recording, macOS may ask you to quit and reopen Lima.

### Location
Sites ask for your location the same way: Lima asks first, then macOS asks once ("Lima would like to use your current location"). Lima uses your Mac's own Location Services. If macOS never asked, or Lima isn't listed under Location Services, open a site that uses your location and allow it in Lima: Lima then asks macOS. A site never waits for ever: if your Mac has no position for it within about 8 seconds, the site hears that the location isn't available, and a bar on the tab says why: **macOS is blocking Lima's location**, **Location Services is off on this Mac**, **Lima is waiting for macOS to allow location** (macOS's prompt is up), or **Lima couldn't find this Mac's location**. Choose **Open Location Settings** to go straight to Privacy & Security → Location Services, turn on Lima, come back, and choose **Try Again**. If macOS has no position after a few seconds but hasn't refused Lima (Location Services off, or no fix), Lima asks Google's location service instead, which estimates where you are from your IP address, usually to within a town. Lima reuses that answer for five minutes. It never does this when macOS is blocking Lima, and Settings → **Privacy & Security** → **Find My Location Through Google When macOS Can't** turns it off. The site panel lists Location once you've allowed or blocked it. For Today's weather you can always choose a city instead. If location still doesn't work, Settings → **About Lima** → **Diagnostics and support** has a **Location** line that says what's in the way: macOS blocking Lima, Location Services off, macOS not asked yet, or Google's service failing (with its answer).

### 3. Test your devices in Lima
Open Settings → **About Lima**, expand **Diagnostics and support** and find **Camera & microphone**.
- **Test microphone** shows a level meter; **Test camera** shows a preview. Each turns itself off after 20 seconds.
- **Play test sound** checks your speakers.
- If macOS blocks a device, the result says so and offers **Open Camera Settings** or **Open Microphone Settings**, which goes straight to the right pane.

### 4. Reset Lima's permissions
If camera or microphone stopped working after an update, macOS may be holding an old decision.
1. In the same place, open **Troubleshoot macOS permissions** and choose **Reset Media Permissions…**, then confirm.
2. Quit Lima and open it again.
3. Join your call and choose **Allow** when Lima and macOS ask.

**Open Screen Recording Settings** next to it goes straight to the screen sharing pane.

### 5. Still stuck?
- Close other apps that might be using the camera, such as another video call. The test says "Another app may be using it" when that's the case.
- Unplug and replug a USB camera or headset, then choose it again in the site's own settings.
- Run **Run checks** in Diagnostics, then send a report from Settings → About Lima → **Report Issue…** with **Include diagnostics** ticked. You see every line first, and nothing is sent until you press Send.
