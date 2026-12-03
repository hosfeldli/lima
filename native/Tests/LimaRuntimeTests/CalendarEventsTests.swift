import Testing
@testable import LimaRuntime

@Test func calendarEventsFindTheirJoinLink() {
    #expect(Runtime.meetingLink([nil, "Room 4", "Join: https://meet.google.com/abc-defg-hij."]) == "https://meet.google.com/abc-defg-hij")
    #expect(Runtime.meetingLink(["https://acme.zoom.us/j/123456?pwd=x"]) == "https://acme.zoom.us/j/123456?pwd=x")
    #expect(Runtime.meetingLink(["https://evil.example/meet.google.com/abc-defg-hij"]) == nil)
    #expect(Runtime.meetingLink(["Lunch at noon"]) == nil)
}
