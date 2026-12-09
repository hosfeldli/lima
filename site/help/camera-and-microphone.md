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
Sites ask for your location the same way: Lima asks first, then macOS asks once ("Lima would like to use your current location"). Lima uses your Mac's own Location Services, and once you allow it in macOS the site gets your position straight away, without reloading. If macOS never asked, or Lima isn't listed under Location Services, open a site that uses your location and allow it in Lima: Lima then asks macOS. If macOS has location off for Lima, allowing the site shows a bar on the tab: **macOS is blocking Lima's location**, with **Open System Settings**. Turn on Lima in Privacy & Security → **Location Services**, come back, and choose **Try Again**. The site panel lists Location once you've allowed or blocked it. For Today's weather you can always choose a city instead.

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
