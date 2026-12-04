import Foundation
import Testing
@testable import LimaRuntime

@Test func calendarEventsFindTheirJoinLink() {
    #expect(Runtime.meetingLink([nil, "Room 4", "Join: https://meet.google.com/abc-defg-hij."]) == "https://meet.google.com/abc-defg-hij")
    #expect(Runtime.meetingLink(["https://acme.zoom.us/j/123456?pwd=x"]) == "https://acme.zoom.us/j/123456?pwd=x")
    #expect(Runtime.meetingLink(["https://evil.example/meet.google.com/abc-defg-hij"]) == nil)
    #expect(Runtime.meetingLink(["Lunch at noon"]) == nil)
}

@Test func eventsComeFromTheTimeInTheText() throws {
    let monday = try #require(ISO8601DateFormatter().date(from: "2026-12-07T09:00:00Z"))
    let lunch = try #require(Runtime.eventTime(in: "Lunch with Ana on December 11, 2026 at 1:00 pm", now: monday))
    #expect(!lunch.allDay && lunch.duration == 3600)
    #expect(lunch.title == "Lunch with Ana")
    #expect(Calendar.current.component(.hour, from: lunch.start) == 13)
    let launch = try #require(Runtime.eventTime(in: "Launch day: December 15, 2026", now: monday))
    #expect(launch.allDay && launch.duration == 86400 && launch.title == "Launch day")
    #expect(Runtime.eventTime(in: "No time mentioned here") == nil)
}
