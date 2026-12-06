#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <iomanip>
#include <iostream>
#include <poll.h>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

// Local east/north/depth coordinates, metres. Depth is positive down.
struct Point { double x, y, depth; };
constexpr double dt = 0.02;
const std::vector<Point> route = {{15,15,12}, {15,85,12}, {40,85,12},
    {40,15,12}, {65,15,12}, {65,85,12}, {90,85,12}, {90,15,12}};

struct Simulation {
    Point p{0,0,0};
    double vx=0, vy=0, vz=0, cx=0.15, cy=0.05, battery=100, drain=0.018;
    double time=0, distance=0;
    unsigned long tick=0, sequence=0;
    size_t waypoint=0;
    size_t reached_waypoints=0;
    std::string state="idle", reason="Awaiting survey start";

    void command(const std::string& line) {
        std::istringstream in(line);
        std::string cmd; in >> cmd;
        if (cmd=="start" && (state=="idle" || state=="completed") && battery>20) {
            waypoint=0; reached_waypoints=0; state="surveying"; reason="Survey started";
        } else if (cmd=="pause" && state=="surveying") {
            state="paused"; reason="Operator pause; holding position";
        } else if (cmd=="resume" && state=="paused" && battery>20) {
            state="surveying"; reason="Survey resumed";
        } else if (cmd=="return" && state!="idle" && state!="completed" && state!="depleted") {
            state="returning"; reason="Operator requested return";
        } else if (cmd=="reset") {
            const auto old_cx=cx, old_cy=cy, old_drain=drain;
            *this=Simulation{}; cx=old_cx; cy=old_cy; drain=old_drain;
        } else if (cmd=="current") {
            double x,y;
            if (in>>x>>y && std::isfinite(x) && std::isfinite(y) && std::hypot(x,y)<=3) { cx=x; cy=y; }
        } else if (cmd=="battery") {
            double value;
            if (in>>value && std::isfinite(value)) battery=std::clamp(value,0.0,100.0);
        }
    }

    void update() {
        ++tick; time=tick*dt;
        if (battery<=20 && (state=="surveying" || state=="paused")) {
            state="returning"; reason="Low battery; returning to start";
        }
        if (battery<=0 && state!="idle" && state!="completed") {
            state="depleted"; reason="Battery depleted; propulsion unavailable";
        }
        if (state=="idle" || state=="completed") { vx=vy=vz=0; return; }

        const bool navigating=state=="surveying" || state=="returning";
        const Point target=state=="returning" ? Point{0,0,0} : route[waypoint];
        // Velocity guidance with current compensation, limited water-relative speed.
        double desired_x=navigating ? (target.x-p.x)*0.7 : 0;
        double desired_y=navigating ? (target.y-p.y)*0.7 : 0;
        const double ground_speed=std::hypot(desired_x,desired_y);
        if (ground_speed>1.5) { desired_x*=1.5/ground_speed; desired_y*=1.5/ground_speed; }
        double water_x=desired_x-cx, water_y=desired_y-cy;
        const double water_speed=std::hypot(water_x,water_y);
        if (water_speed>1.8) { water_x*=1.8/water_speed; water_y*=1.8/water_speed; }
        if (state=="depleted") water_x=water_y=0;
        const double response=1-std::exp(-dt/0.6);
        vx+=(water_x+cx-vx)*response; vy+=(water_y+cy-vy)*response;
        double desired_z=navigating ? std::clamp((target.depth-p.depth)*0.7,-0.6,0.6) : 0;
        if (state=="depleted") desired_z=0;
        vz+=(desired_z-vz)*response;
        p.x+=vx*dt; p.y+=vy*dt; p.depth=std::max(0.0,p.depth+vz*dt);
        distance+=std::hypot(vx,vy)*dt;
        battery=std::max(0.0,battery-dt*(drain+0.009*std::hypot(water_x,water_y)));
        if (navigating && std::hypot(target.x-p.x,target.y-p.y)<0.6 && std::abs(target.depth-p.depth)<0.3) {
            if (state=="returning") {
                p={0,0,0}; vx=vy=vz=0; state="completed"; reason="Vehicle recovered at start";
            } else {
                ++reached_waypoints;
                if (++waypoint==route.size()) {
                    waypoint=route.size()-1; state="returning"; reason="Survey complete; returning to start";
                } else reason="Waypoint reached";
            }
        }
    }

    void telemetry() {
        std::cout<<std::fixed<<std::setprecision(4)
            <<"{\"type\":\"telemetry\",\"seq\":"<<sequence++<<",\"tick\":"<<tick
            <<",\"sim_time\":"<<time<<",\"state\":\""<<state<<"\",\"reason\":\""<<reason
            <<"\",\"x\":"<<p.x<<",\"y\":"<<p.y<<",\"depth\":"<<p.depth
            <<",\"speed\":"<<std::hypot(vx,vy)<<",\"battery\":"<<battery
            <<",\"distance\":"<<distance<<",\"current_x\":"<<cx<<",\"current_y\":"<<cy
            <<",\"waypoint\":"<<waypoint<<",\"reached_waypoints\":"<<reached_waypoints
            <<",\"waypoint_count\":"<<route.size()<<",\"route\":[";
        for (size_t i=0;i<route.size();++i) {
            if(i) std::cout<<',';
            std::cout<<"["<<route[i].x<<","<<route[i].y<<","<<route[i].depth<<"]";
        }
        std::cout<<"]}"<<std::endl;
    }
};

int main(int argc,char** argv) {
    Simulation sim;
    long steps=-1;
    bool autostart=false;
    try {
        for(int i=1;i<argc;++i) {
            const std::string arg=argv[i];
            if (arg=="--autostart") { autostart=true; continue; }
            if (i+1>=argc) throw std::invalid_argument("Missing flag value");
            const std::string value=argv[++i];
            size_t used=0;
            if (arg=="--steps") {
                steps=std::stol(value,&used);
                if (steps<0) throw std::invalid_argument("Steps must be nonnegative");
            } else if (arg=="--battery" || arg=="--drain") {
                const double parsed=std::stod(value,&used);
                if (!std::isfinite(parsed) || parsed<0 || parsed>100)
                    throw std::invalid_argument("Battery and drain must be finite values from 0 to 100");
                if (arg=="--battery") sim.battery=parsed;
                else sim.drain=parsed;
            } else throw std::invalid_argument("Unknown flag");
            if (used!=value.size()) throw std::invalid_argument("Invalid numeric value");
        }
    } catch (const std::exception& error) {
        std::cerr<<error.what()<<"\nUsage: survey_sim [--autostart] [--steps N] [--battery PERCENT] [--drain PERCENT_PER_SECOND]\n";
        return 2;
    }
    if (autostart) sim.command("start");
    std::string input;
    bool stdin_open=true;
    sim.telemetry();
    auto deadline=std::chrono::steady_clock::now();
    for(long step=0; steps<0 || step<steps; ++step) {
        if (stdin_open) {
            pollfd fd{STDIN_FILENO,POLLIN,0};
            if(poll(&fd,1,0)>0 && (fd.revents&(POLLIN|POLLHUP))) {
                char buffer[1024]; const auto count=read(STDIN_FILENO,buffer,sizeof(buffer));
                if(count<=0) stdin_open=false;
                else {
                    input.append(buffer,static_cast<size_t>(count));
                    size_t end;
                    while((end=input.find('\n'))!=std::string::npos) {
                        sim.command(input.substr(0,end)); input.erase(0,end+1);
                    }
                }
            }
        }
        sim.update();
        if(sim.tick%5==0) sim.telemetry(); // 10 Hz telemetry, 50 Hz physics.
        if(steps<0) {
            deadline+=std::chrono::milliseconds(20);
            std::this_thread::sleep_until(deadline);
        }
    }
}
